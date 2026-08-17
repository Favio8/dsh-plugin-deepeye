/**
 * Paste compatibility: transparently translate pasted image attachments into
 * vision-model text before they reach text-only adapters (e.g. DeepSeek).
 *
 * Two layers are needed to make pasting images work end to end:
 *
 * 1. **Admission** — the host API gateway (`dsh-host-apiproxy`) rejects
 *    image-bearing prompts before they reach any session when the selected
 *    model explicitly lacks the `image` input modality, surfacing
 *    "当前模型不支持图片" to the user. `patchTextOnlyCapability` wraps
 *    `ctx.llm.resolveModelInfo` so text-only models advertise *unknown*
 *    image capability, which passes admission and lets the image message be
 *    committed to the session.
 * 2. **Translation** — the `llm/stream` waterfall listener sees the committed
 *    image block, reads the attachment (`ctx.attachments`), asks the vision
 *    backend (VisionEngine) to describe it, replaces the image block with a
 *    text block carrying that description, and replays the rewritten request
 *    through `ctx.llm.stream()`.
 *
 * Rewriting never mutates the frozen LOOP-built request: it reads
 * `options.messages` and constructs a fresh request whose image blocks are
 * already gone, so a replayed request naturally has nothing left to rewrite.
 * As a safety net, `maybeRewrite` also refuses to replay a request that still
 * contains image blocks (e.g. images in non-user messages), preventing an
 * accidental reentrant loop.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {
  ContentBlock,
  GenerateOptions,
  ImageBlock,
  Message,
  TextBlock,
} from '@deepseek-ai/dsh-llm'
import type { Config } from './config.ts'
import type { VisionEngine } from './engine.ts'
import { PASTE_DESCRIBE_PROMPT } from './prompts.ts'

/** Marker for the once-only `resolveModelInfo` patch (HMR-safe). */
const CAPABILITY_PATCH_MARKER = '__deepeye.pasteCompat.capabilityPatch'

/** One vision-translated image rendered as a text block. */
const TRANSLATION_TEMPLATE = (index: number, text: string) =>
  `[用户粘贴的图片 ${index}（由 DeepEye 视觉模型翻译的内容）：\n${text}\n图片 ${index} 翻译结束]`

/** Fallback text when vision translation fails; keeps the session usable. */
const FALLBACK_TEMPLATE = (index: number) =>
  `[用户粘贴了一张图片（图片 ${index}），但视觉翻译失败，图片内容不可见。请告知用户当前模型无法直接查看图片，可建议其截图后使用 vision_clipboard 工具分析剪贴板。]`

/**
 * Install the `llm/stream` waterfall listener that performs paste-image
 * translation. No-op for requests without image blocks; replayed requests
 * carry only text blocks, so they pass straight through to the adapter.
 */
export function applyPasteCompat(
  ctx: Context,
  config: Config,
  engine: VisionEngine,
): () => void {
  const disposers: Array<() => void> = []
  try {
    const patchDispose = patchTextOnlyCapability(ctx)
    if (patchDispose === null) {
      // A previous plugin instance is still active (its disposer was not run).
      // Avoid stacking a second llm/stream listener, which could translate the
      // same image twice or create a reentrant loop.
      console.warn(
        '[deepeye-vision] paste-compat: resolveModelInfo is already patched by a previous instance; skipping duplicate listener registration.',
      )
      return () => {}
    }
    disposers.push(patchDispose)
    disposers.push(ctx.on('llm/stream', function (options, next) {
      return (async function* () {
        const rewritten = await maybeRewrite(ctx, config, engine, options)
        if (rewritten === null) {
          yield* next()
          return
        }
        // Replay the rewritten request through the full waterfall. It contains
        // no image blocks, so this listener will not match it again.
        yield* ctx.llm.stream(rewritten)
      })()
    }))
  } catch (error) {
    // Roll back if the listener registration itself fails.
    for (const dispose of [...disposers].reverse()) dispose()
    throw error
  }

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    // Dispose listeners before restoring the monkey-patched model info.
    for (const dispose of [...disposers].reverse()) dispose()
  }
}

/**
 * Wrap `ctx.llm.resolveModelInfo` so text-only models report their image
 * capability as *unknown* instead of an explicit negative.
 *
 * This is required because the host API gateway (`dsh-host-apiproxy`) rejects
 * image-bearing prompts at admission when the selected model explicitly lacks
 * the `image` input modality (`MODEL_DOES_NOT_SUPPORT_IMAGES`) — before any
 * `llm/stream` listener could translate the image. Treating text-only models
 * as unknown lets the image message reach the session, where the waterfall
 * listener above translates it into text for the text-only adapter.
 *
 * The patch is applied once per runtime instance (marker-guarded for HMR) and
 * only changes the modality *advertisement*, never model routing or request
 * payloads. Image-capable models keep their modalities untouched.
 */
function patchTextOnlyCapability(ctx: Context): (() => void) | null {
  const llm = ctx.llm
  if (llm === undefined || typeof llm.resolveModelInfo !== 'function') return null
  const marker = llm as unknown as Record<string, unknown>
  if (marker[CAPABILITY_PATCH_MARKER] === true) return null

  const original = llm.resolveModelInfo.bind(llm)
  const patched = async (provider: string, model: string, signal?: AbortSignal) => {
    const info = await original(provider, model, signal)
    if (
      info.inputModalities !== undefined &&
      !info.inputModalities.includes('image')
    ) {
      return { ...info, inputModalities: undefined }
    }
    return info
  }
  llm.resolveModelInfo = patched as typeof llm.resolveModelInfo
  marker[CAPABILITY_PATCH_MARKER] = true

  return () => {
    if (llm.resolveModelInfo === patched) {
      llm.resolveModelInfo = original
    }
    marker[CAPABILITY_PATCH_MARKER] = false
  }
}

/**
 * Decide whether and how to rewrite one request.
 *
 * @returns a rewritten request, or null when no rewrite is needed.
 */
async function maybeRewrite(
  ctx: Context,
  config: Config,
  engine: VisionEngine,
  options: GenerateOptions,
): Promise<GenerateOptions | null> {
  const images = collectImageBlocks(options)
  if (images.length === 0) return null

  if (config.pasteCompat === 'auto' && (await modelSupportsImages(ctx, options))) {
    // The target model can consume images natively; leave the request alone.
    return null
  }

  const rewrittenMessages: Message[] = []
  let index = 0
  for (const message of options.messages) {
    if (message.role !== 'user' || !message.content.some((b) => b.type === 'image')) {
      rewrittenMessages.push(message)
      continue
    }
    const content: ContentBlock[] = [...message.content]
    const imageIndexes = message.content
      .map((block, blockIndex) => block.type === 'image' ? blockIndex : -1)
      .filter((blockIndex) => blockIndex >= 0)
    const startIndex = index
    const translations = await Promise.all(
      imageIndexes.map((blockIndex, offset) =>
        describeImage(
          ctx,
          engine,
          message.content[blockIndex] as ImageBlock,
          startIndex + offset + 1,
          options.signal,
        ),
      ),
    )
    index += imageIndexes.length
    for (let i = 0; i < imageIndexes.length; i += 1) {
      content[imageIndexes[i]] = translations[i]
    }
    rewrittenMessages.push({ ...message, content })
  }

  const rewritten = { ...options, messages: rewrittenMessages }
  if (collectImageBlocks(rewritten).length > 0) {
    // Safety net: if a request still carries image blocks after rewriting
    // (e.g. images in non-user messages), do NOT replay it through this same
    // waterfall. Replaying would recursively hit this listener forever.
    console.warn(
      '[deepeye-vision] paste-compat: request still contains image blocks after rewrite; passing through unchanged to avoid a rewrite loop.',
    )
    return null
  }
  return rewritten
}

/** Every image block found in user messages, in request order. */
function collectImageBlocks(options: GenerateOptions): ImageBlock[] {
  const blocks: ImageBlock[] = []
  for (const message of options.messages) {
    if (message.role !== 'user') continue
    for (const block of message.content) {
      if (block.type === 'image') blocks.push(block)
    }
  }
  return blocks
}

/**
 * Whether the resolved target model declares image input support.
 *
 * A missing or empty `inputModalities` is treated as unknown/negative
 * capability, so the request is conservatively rewritten rather than risking
 * a text-only adapter rejecting it. Failures to resolve also fall back to
 * rewriting.
 */
async function modelSupportsImages(
  ctx: Context,
  options: GenerateOptions,
): Promise<boolean> {
  try {
    const info = await ctx.llm.resolveModelInfo(
      options.provider,
      options.model,
      options.signal,
    )
    return info.inputModalities?.includes('image') ?? false
  } catch {
    return false
  }
}

/** Translate one image attachment into a text block. */
async function describeImage(
  ctx: Context,
  engine: VisionEngine,
  block: ImageBlock,
  index: number,
  signal?: AbortSignal,
): Promise<TextBlock> {
  try {
    const stored = await ctx.attachments.readImage(block.attachment, signal)
    const base64 = Buffer.from(stored.data).toString('base64')

    // No usable vision backend configured: skip the doomed API attempt and
    // fall back to the guidance text immediately (no 401 noise per paste).
    if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
    if (!engine.isConfigured()) {
      throw new Error('vision backend is not configured (no API key)')
    }

    const text = await engine.runRaw(
      base64,
      stored.ref.mediaType,
      PASTE_DESCRIBE_PROMPT,
      undefined,
      signal,
    )
    return { type: 'text', text: TRANSLATION_TEMPLATE(index, text) }
  } catch (error) {
    // User cancelled the stream: propagate so the request aborts cleanly
    // instead of injecting a fallback block into a cancelled turn.
    if (signal?.aborted) throw error
    console.warn(
      '[deepeye-vision] paste-compat: failed to translate pasted image:',
      error,
    )
    return { type: 'text', text: FALLBACK_TEMPLATE(index) }
  }
}

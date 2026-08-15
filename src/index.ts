/**
 * dsh-plugin-deepeye — DeepSeek Harness native vision plugin.
 *
 * Registers five vision tools on `ctx.tools`, injects a system-prompt
 * section so the model knows when to use vision capabilities, and (when the
 * host provides a web server) mounts the settings-card API at
 * `/api/deepeye-vision/*` for config read/write routing and the vision
 * model manifest.
 *
 * Cordis plugin shape: { name, inject, Config, apply(ctx, config) }
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createVisionCardApi, createVisionCardHandler, type HttpReqLike, type HttpResLike } from './api.ts'
import { Config } from './config.ts'
import { VisionEngine } from './engine.ts'
import { applyPasteCompat } from './paste-compat.ts'
import { extractLayoutJson } from './layout.ts'
import { VisionError, messageOf } from './errors.ts'
import {
  DESCRIBE_PROMPT,
  OCR_PROMPT,
  CLIPBOARD_DESCRIBE_PROMPT,
  LAYOUT_BASIC_PROMPT,
  LAYOUT_DETAILED_EXTRA,
} from './prompts.ts'

export const name = 'deepeye-vision'
export const inject = ['tools', 'systemPrompt', 'llm', 'attachments', 'webServer']
export { Config }
export { applyPasteCompat } from './paste-compat.ts'
export { createVisionCardApi, createVisionCardHandler } from './api.ts'
export { clearDiscoveryCache, discoverFromProviders, discoverVisionModels, fetchProviderModels, findPiAiDataDir, readCatalogVisionModels, readConfiguredProviders } from './discovery.ts'
export { DEFAULT_VISION_MODEL, VISION_MODEL_MANIFEST } from './models.ts'
export { readDeepeyePatchConfig, writeDeepeyePatchConfig } from './patch-config.ts'
export { findCatalogModelEntries, readCatalogProvider, resolvePiAiEndpoint, resolvePiAiKey, resolvePiAiKeyInfo } from './pi-ai.ts'
export { probeVisionEndpoint } from './api.ts'
export { resolveApiKey, resolveApiKeySource } from './config.ts'

/** Check if image_source looks like a local file path (not URL/data URI). */
function isLocalPath(source: string): boolean {
  return !source.startsWith('data:') && !/^https?:\/\//i.test(source)
}

/** Shorten a path for display: keep filename + one parent dir. */
function shortPath(source: string): string {
  const parts = source.replace(/\\/g, '/').split('/')
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : source
}

/** Convert a local image source to a filesystem path for UI location display. */
function locationPath(source: string): string {
  if (source.startsWith('file://')) {
    try {
      return fileURLToPath(source)
    } catch {
      return source
    }
  }
  return source
}

/** Probe sharp availability exactly once per process (log spam guard). */
let sharpProbed = false
function probeSharp(): void {
  if (sharpProbed) return
  sharpProbed = true
  void import('sharp').catch(() => {
    console.warn(
      '[deepeye-vision] sharp 未安装：图片将不做缩放/JPEG 转换（token 开销更大，且超过模型输入上限时可能失败）。请在插件目录运行 `pnpm install` 安装依赖后重启 dsh。',
    )
  })
}

function applyPlugin(ctx: Context, config: Config, disposers: Array<() => void>) {
  const engine = new VisionEngine(config)

  // One-shot sharp availability probe: missing native deps surface early
  // instead of silently degrading every image to unresized fallback.
  probeSharp()

  // ─── Paste compatibility (llm/stream waterfall) ───────────────────────
  // Translates pasted image attachments into vision-translated text before
  // text-only adapters (e.g. DeepSeek) reject them. 'auto' rewrites only when
  // the target model lacks image input; set pasteCompat: 'off' to disable.
  if (config.pasteCompat !== 'off') {
    disposers.push(applyPasteCompat(ctx, config, engine))
  }

  // ─── System Prompt Section ────────────────────────────────────────────
  disposers.push(ctx.systemPrompt.section({
    name: 'deepeye-vision',
    order: 150,
    text: () =>
      [
        '## Vision Capabilities (DeepEye)',
        '',
        'You have vision tools available via the DeepEye plugin.',
        'Use them when the user asks about images, screenshots, UI designs,',
        'or when visual information would help answer a question.',
        '',
        'Available vision tools:',
        '- `vision_describe` — Describe an image in detail (layout, elements, colors, issues)',
        '- `vision_ocr` — Extract text from an image (OCR)',
        '- `vision_ask` — Ask a question about an image',
        '- `vision_layout` — Structured UI layout analysis (returns JSON)',
        '- `vision_clipboard` — Analyze the latest clipboard screenshot',
        '',
        'Image sources can be: local file paths, http(s) URLs, or base64 data URIs.',
      ].join('\n'),
  }))

  // ─── Tool: vision_describe ────────────────────────────────────────────
  disposers.push(ctx.tools.register(
    defineTool({
      name: 'vision_describe',
      description:
        'Describe the content of an image in detail. Supports local file paths, HTTP(S) URLs, and base64 data URIs.',
      parameters: {
        image_source: {
          type: 'string',
          required: true,
          description:
            'Image source: local file path, http(s) URL, or data:image/...;base64,... data URI.',
        },
        prompt: {
          type: 'string',
          description:
            'Optional custom prompt. Defaults to a structured description covering layout, elements, colors, and issues.',
        },
        model: {
          type: 'string',
          description: 'Optional model name override for this call.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      presentCall(args) {
        return {
          card: 'generic',
          title: `Describe image: ${shortPath(args.image_source)}`,
          kind: 'read',
          locations: isLocalPath(args.image_source)
            ? [{ path: locationPath(args.image_source) }]
            : undefined,
        }
      },
      presentResult(args, result) {
        return {
          card: 'generic',
          title: `Image described: ${shortPath(args.image_source)}`,
          content: result.content,
        }
      },
      async execute(args, exec) {
        const prompt = args.prompt || DESCRIBE_PROMPT
        const result = await engine.run(
          args.image_source,
          prompt,
          args.model || undefined,
          exec.signal,
        )
        return `图片分析结果：\n${result}`
      },
    }),
  ))

  // ─── Tool: vision_ocr ─────────────────────────────────────────────────
  disposers.push(ctx.tools.register(
    defineTool({
      name: 'vision_ocr',
      description:
        'Extract text from an image (OCR). Preserves original layout, adds no commentary.',
      parameters: {
        image_source: {
          type: 'string',
          required: true,
          description:
            'Image source: local file path, http(s) URL, or base64 data URI.',
        },
        language: {
          type: 'string',
          description:
            'Recognition language hint. Default "auto" for automatic detection.',
        },
        model: {
          type: 'string',
          description: 'Optional model name override for this call.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      presentCall(args) {
        return {
          card: 'generic',
          title: `OCR: ${shortPath(args.image_source)}`,
          kind: 'read',
          locations: isLocalPath(args.image_source)
            ? [{ path: locationPath(args.image_source) }]
            : undefined,
        }
      },
      presentResult(args, result) {
        return {
          card: 'generic',
          title: `OCR extracted: ${shortPath(args.image_source)}`,
          content: result.content,
        }
      },
      async execute(args, exec) {
        let prompt = OCR_PROMPT
        if (args.language && args.language !== 'auto') {
          prompt += ` 优先识别语言：${args.language}`
        }
        // Deterministic empty-result behavior instead of noise or blank output.
        prompt +=
          ' 如果图中没有文字，请直接回复：图中未检测到文字。如果图片无法识别，请如实说明。'
        const result = await engine.run(
          args.image_source,
          prompt,
          args.model || undefined,
          exec.signal,
        )
        if (!result.trim()) {
          throw new VisionError(
            'empty',
            'OCR 未识别到任何文字内容。可确认图片是否包含文字，或换模型（如 glm-4v-flash）重试。',
          )
        }
        return result
      },
    }),
  ))

  // ─── Tool: vision_ask ─────────────────────────────────────────────────
  disposers.push(ctx.tools.register(
    defineTool({
      name: 'vision_ask',
      description:
        'Ask a question about an image and get an answer based on its visual content.',
      parameters: {
        image_source: {
          type: 'string',
          required: true,
          description:
            'Image source: local file path, http(s) URL, or base64 data URI.',
        },
        question: {
          type: 'string',
          required: true,
          description: 'The question to answer about the image.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      presentCall(args) {
        return {
          card: 'generic',
          title: `Ask: "${args.question.slice(0, 50)}"`,
          kind: 'search',
          locations: isLocalPath(args.image_source)
            ? [{ path: locationPath(args.image_source) }]
            : undefined,
        }
      },
      presentResult(args, result) {
        return {
          card: 'generic',
          title: `Vision answer: "${args.question.slice(0, 50)}"`,
          content: result.content,
        }
      },
      async execute(args, exec) {
        const prompt = `根据图片回答：${args.question}`
        return engine.run(args.image_source, prompt, undefined, exec.signal)
      },
    }),
  ))

  // ─── Tool: vision_layout ──────────────────────────────────────────────
  disposers.push(ctx.tools.register(
    defineTool({
      name: 'vision_layout',
      description:
        'Analyze UI screenshot layout structure. Returns JSON with element types, positions, and optional styles. Ideal for frontend recreation.',
      parameters: {
        image_source: {
          type: 'string',
          required: true,
          description:
            'Image source: local file path, http(s) URL, or base64 data URI.',
        },
        detail: {
          type: 'string',
          description:
            'Analysis depth: "basic" (type+position) or "detailed" (adds colors, font sizes, etc). Default "basic".',
        },
        model: {
          type: 'string',
          description: 'Optional model name override for this call.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      presentCall(args) {
        const detail = args.detail || 'basic'
        return {
          card: 'generic',
          title: `Layout analysis (${detail}): ${shortPath(args.image_source)}`,
          kind: 'read',
          locations: isLocalPath(args.image_source)
            ? [{ path: locationPath(args.image_source) }]
            : undefined,
        }
      },
      presentResult(args, result) {
        return {
          card: 'generic',
          title: `Layout JSON: ${shortPath(args.image_source)}`,
          content: result.content,
        }
      },
      async execute(args, exec) {
        const detail = args.detail || 'basic'
        const prompt =
          detail === 'detailed'
            ? LAYOUT_BASIC_PROMPT + LAYOUT_DETAILED_EXTRA
            : LAYOUT_BASIC_PROMPT

        const text = await engine.run(
          args.image_source,
          prompt,
          args.model || undefined,
          exec.signal,
        )

        // Robust JSON extraction (fenced blocks / balanced braces); throws a
        // classified layout error with the model's raw response on failure.
        const parsed = extractLayoutJson(text)
        return JSON.stringify(parsed, null, 2)
      },
    }),
  ))

  // ─── Tool: vision_clipboard ───────────────────────────────────────────
  disposers.push(ctx.tools.register(
    defineTool({
      name: 'vision_clipboard',
      description:
        'Analyze the latest image in the system clipboard (no paste needed). User takes a screenshot, then this tool analyzes it directly.',
      parameters: {
        prompt: {
          type: 'string',
          description:
            'Optional analysis prompt. Defaults to screenshot description.',
        },
        model: {
          type: 'string',
          description: 'Optional model name override for this call.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      presentCall() {
        return {
          card: 'generic',
          title: 'Analyze clipboard screenshot',
          kind: 'read',
        }
      },
      presentResult(_args, result) {
        return {
          card: 'generic',
          title: 'Clipboard analysis result',
          content: result.content,
        }
      },
      async execute(args, exec) {
        // Platform-specific clipboard access (async, cancellable, non-blocking)
        const snapshot = await grabClipboardImage(exec.signal)

        if (snapshot.kind === 'empty') {
          return '剪贴板中没有图片。请先截图（如 Win+Shift+S 会自动复制到剪贴板）或复制一张图片后再试。'
        }
        if (snapshot.kind === 'text') {
          return `剪贴板中当前是文本而不是图片，本工具无法分析：${JSON.stringify(snapshot.textPreview)}…\n请先截图（如 Win+Shift+S）或用含图片的剪贴板内容，再调用本工具。`
        }
        if (snapshot.kind === 'error') {
          return `读取剪贴板失败：${snapshot.detail} 请确认系统剪贴板可用后重试。`
        }

        const prompt = args.prompt || CLIPBOARD_DESCRIBE_PROMPT
        const result = await engine.runRaw(
          snapshot.base64 as string,
          'image/png',
          prompt,
          args.model || undefined,
          exec.signal,
        )
        return `剪贴板图片分析结果：\n${result}`
      },
    }),
  )

  // ─── Settings card API (config read/write + model manifest) ───────────
  // Mounted when the host provides a web server (web profile combo):
  //   GET  /api/deepeye-vision/config — current patch config + key source
  //   POST /api/deepeye-vision/config — merge-write back to the profile
  //                                      patch layer (live via config HMR)
  //   GET  /api/deepeye-vision/models — vision model manifest / probe
  // See src/api.ts for the implementation.
  const webServer = (ctx as Context & { webServer?: WebServerLike }).webServer
  if (webServer !== undefined) {
    const disposeRoutes = webServer.register({
      kind: 'prefix',
      path: '/api/deepeye-vision',
      handler: createVisionCardHandler(createVisionCardApi()),
    })
    console.log('[deepeye-vision] settings card API mounted at /api/deepeye-vision')
    if (disposeRoutes !== undefined) disposers.push(disposeRoutes)
  }

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    // Dispose in reverse registration order (listeners first, then tools, then routes).
    for (const dispose of [...disposers].reverse()) dispose()
  }
}

/** Minimal webServer service shape (structural, matches the web combo). */
interface WebServerLike {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: HttpReqLike, res: HttpResLike) => void | Promise<void>
  }): () => void
}
}

/**
 * Public Cordis entry point.
 *
 * If plugin setup fails part-way through, already-registered effects are
 * rolled back so a later reload/retry does not start from a half-initialized
 * plugin state.
 */
export function apply(ctx: Context, config: Config) {
  const disposers: Array<() => void> = []
  try {
    return applyPlugin(ctx, config, disposers)
  } catch (error) {
    for (const dispose of [...disposers].reverse()) dispose()
    throw error
  }
  }
}

/** Outcome of probing the system clipboard. */
type ClipboardSnapshot =
  | { kind: 'image'; base64: string }
  | { kind: 'text'; textPreview: string }
  | { kind: 'empty' }
  | { kind: 'error'; detail: string }

/** PowerShell script that reports clipboard content with a kind prefix. */
const CLIPBOARD_PROBE_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
$img = [System.Windows.Forms.Clipboard]::GetImage()
if ($img -ne $null) {
  $ms = New-Object System.IO.MemoryStream
  $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  Write-Output ("IMG:" + [Convert]::ToBase64String($ms.ToArray()))
} else {
  $txt = [System.Windows.Forms.Clipboard]::GetText()
  if ($txt -ne $null -and $txt.Length -gt 0) {
    $p = $txt.Substring(0, [Math]::Min(60, $txt.Length)) -replace "[\\r\\n]+", " "
    Write-Output ("TXT:" + $p)
  } else {
    Write-Output "NONE"
  }
}`

/**
 * Run the clipboard probe as an async child process.
 *
 * Uses `-EncodedCommand` (UTF-16LE base64) so the inline script needs no
 * shell-quoting; spawns instead of execSync so the host event loop is never
 * blocked, and honors the tool's AbortSignal for true cancellation.
 */
function runClipboardProbe(
  signal?: AbortSignal,
  timeoutMs = 10000,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const encoded = Buffer.from(CLIPBOARD_PROBE_SCRIPT, 'utf16le').toString('base64')
    const child = spawn(
      'powershell',
      ['-NoProfile', '-Sta', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )

    let stdout = ''
    let stderr = ''
    let settled = false
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk })

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(() => reject(new Error(`读取剪贴板超时（${timeoutMs}ms）`)))
    }, timeoutMs)
    const onAbort = () => {
      child.kill()
      finish(() => reject(signal?.reason ?? new Error('剪贴板读取已取消')))
    }
    if (signal) {
      if (signal.aborted) {
        child.kill()
        finish(() => reject(signal.reason ?? new Error('剪贴板读取已取消')))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    child.on('error', (error) => finish(() => reject(error)))
    child.on('close', (code) => {
      if (code === 0) {
        finish(() => resolve(stdout.trim()))
      } else {
        finish(() => reject(new Error(stderr.trim() || `读取剪贴板失败（退出码 ${code}）`)))
      }
    })
  })
}

/**
 * Grab an image from the system clipboard (Windows).
 *
 * Non-blocking and cancellable: spawns a PowerShell probe and resolves with a
 * classified snapshot (image / text / empty / error). On other platforms it
 * reports an unsupported error instead of silently returning null.
 */
async function grabClipboardImage(signal?: AbortSignal): Promise<ClipboardSnapshot> {
  if (process.platform !== 'win32') {
    return { kind: 'error', detail: '当前平台不支持剪贴板读取（仅 Windows）。' }
  }

  let output: string
  try {
    output = await runClipboardProbe(signal)
  } catch (error) {
    if (signal?.aborted) throw error // let cancellation propagate cleanly
    return { kind: 'error', detail: messageOf(error) }
  }

  const firstLine = output.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? ''
  if (firstLine.startsWith('IMG:')) {
    const base64 = firstLine.slice(4).trim()
    if (base64) return { kind: 'image', base64 }
    return { kind: 'error', detail: '剪贴板图片读取为空。' }
  }
  if (firstLine.startsWith('TXT:')) {
    return { kind: 'text', textPreview: firstLine.slice(4).trim() }
  }
  return { kind: 'empty' }
}

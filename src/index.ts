/**
 * dsh-plugin-deepeye — DeepSeek Harness native vision plugin.
 *
 * Registers five vision tools on `ctx.tools` and injects a system-prompt
 * section so the model knows when to use vision capabilities.
 *
 * Cordis plugin shape: { name, inject, Config, apply(ctx, config) }
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { Config } from './config.ts'
import { VisionEngine } from './engine.ts'
import { applyPasteCompat } from './paste-compat.ts'
import {
  DESCRIBE_PROMPT,
  OCR_PROMPT,
  CLIPBOARD_DESCRIBE_PROMPT,
  LAYOUT_BASIC_PROMPT,
  LAYOUT_DETAILED_EXTRA,
} from './prompts.ts'

export const name = 'deepeye-vision'
export const inject = ['tools', 'systemPrompt', 'llm', 'attachments']
export { Config }
export { applyPasteCompat } from './paste-compat.ts'

/** Check if image_source looks like a local file path (not URL/data URI). */
function isLocalPath(source: string): boolean {
  return !source.startsWith('data:') && !/^https?:\/\//i.test(source)
}

/** Shorten a path for display: keep filename + one parent dir. */
function shortPath(source: string): string {
  const parts = source.replace(/\\/g, '/').split('/')
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : source
}

export function apply(ctx: Context, config: Config) {
  const engine = new VisionEngine(config)

  // ─── Paste compatibility (llm/stream waterfall) ───────────────────────
  // Translates pasted image attachments into vision-translated text before
  // text-only adapters (e.g. DeepSeek) reject them. 'auto' rewrites only when
  // the target model lacks image input; set pasteCompat: 'off' to disable.
  if (config.pasteCompat !== 'off') {
    applyPasteCompat(ctx, config, engine)
  }

  // ─── System Prompt Section ────────────────────────────────────────────
  ctx.systemPrompt.section({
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
  })

  // ─── Tool: vision_describe ────────────────────────────────────────────
  ctx.tools.register(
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
            ? [{ path: args.image_source }]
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
  )

  // ─── Tool: vision_ocr ─────────────────────────────────────────────────
  ctx.tools.register(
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
            ? [{ path: args.image_source }]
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
        return engine.run(args.image_source, prompt, undefined, exec.signal)
      },
    }),
  )

  // ─── Tool: vision_ask ─────────────────────────────────────────────────
  ctx.tools.register(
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
            ? [{ path: args.image_source }]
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
  )

  // ─── Tool: vision_layout ──────────────────────────────────────────────
  ctx.tools.register(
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
            ? [{ path: args.image_source }]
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

        // Extract JSON from model response (model may wrap in prose)
        const match = text.match(/\{[\s\S]*\}/)
        if (!match) {
          return '布局分析失败：模型未返回有效 JSON'
        }

        try {
          const parsed = JSON.parse(match[0])
          return JSON.stringify(parsed, null, 2)
        } catch {
          return `布局分析失败：JSON 解析错误\n原始返回：${text.slice(0, 500)}`
        }
      },
    }),
  )

  // ─── Tool: vision_clipboard ───────────────────────────────────────────
  ctx.tools.register(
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
        // Platform-specific clipboard access (Windows PowerShell)
        const base64 = await grabClipboardImage()
        if (!base64) {
          return '剪贴板中没有图片。请先截图（如 Win+Shift+S）或复制一张图片后再试。'
        }

        const prompt = args.prompt || CLIPBOARD_DESCRIBE_PROMPT
        const result = await engine.runRaw(
          base64,
          'image/png',
          prompt,
          args.model || undefined,
          exec.signal,
        )
        return `剪贴板图片分析结果：\n${result}`
      },
    }),
  )
}

/**
 * Grab an image from the system clipboard.
 *
 * On Windows, uses PowerShell to read clipboard image data.
 * On other platforms, returns null (not yet supported).
 */
async function grabClipboardImage(): Promise<string | null> {
  if (process.platform !== 'win32') {
    return null
  }

  try {
    const { execSync } = await import('node:child_process')
    // PowerShell script to export clipboard image as base64 PNG
    const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$img = [System.Windows.Forms.Clipboard]::GetImage()
if ($img -eq $null) { Write-Output "" } else {
  $ms = New-Object System.IO.MemoryStream
  $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  [Convert]::ToBase64String($ms.ToArray())
}`
    const result = execSync(
      `powershell -NoProfile -Command "${psScript.replace(/"/g, '\\"').replace(/\n/g, ' ')}"`,
      { encoding: 'utf8', timeout: 10000 },
    ).trim()

    return result || null
  } catch {
    return null
  }
}

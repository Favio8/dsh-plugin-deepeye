/**
 * Image loading and preprocessing utilities.
 *
 * Handles four image source types: local file path, `file://` URL, HTTP(S)
 * URL, and base64 data URI. Preprocessing resizes large images and converts
 * to JPEG for optimal API token usage.
 */
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchWithRetry } from './http.ts'
import { VisionError, messageOf } from './errors.ts'

/** Result of parsing an image source. */
export interface ParsedImage {
  base64Data: string
  mimeType: string
}

/** Options for parsing remote image sources. */
export interface ParseImageSourceOptions {
  /** Per-attempt HTTP timeout in milliseconds. */
  timeoutMs?: number
  /** Maximum accepted download size in bytes. */
  maxBytes?: number
  /** Number of retries for transient download failures. */
  maxRetries?: number
  /** Base retry delay in milliseconds. */
  retryDelay?: number
  /** External abort signal. */
  signal?: AbortSignal
}

/** Known file extension to MIME type mapping. */
const EXT_MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
}

/** Raise a classified image-source error. */
function imageError(cause: unknown, detail: string): never {
  throw new VisionError('image', detail, { cause })
}

/**
 * Parse an image source string into base64 data + MIME type.
 *
 * Supports:
 * - Local file paths (absolute or relative to cwd)
 * - `file://` URLs
 * - http(s):// URLs
 * - data:image/...;base64,... data URIs (charset segments tolerated)
 */
export async function parseImageSource(
  source: string,
  options: ParseImageSourceOptions = {},
): Promise<ParsedImage> {
  // Data URI (may include extra `;charset=…` segments before `;base64,`).
  const dataMatch = source.match(/^data:([^;]+(?:;[^,]*)*);base64,(.+)$/)
  if (dataMatch) {
    const mimeType = dataMatch[1].split(';')[0].trim() || 'image/png'
    if (!mimeType.startsWith('image/')) {
      imageError(null, `data URI 不是图片（mime-type: ${mimeType}）。`)
    }
    return { mimeType, base64Data: dataMatch[2] }
  }

  // A data: prefix that did not match the supported base64 image form is malformed.
  if (source.startsWith('data:')) {
    imageError(null, `无效的 data URI 格式（仅支持 base64 图片）：${source.slice(0, 80)}`)
  }

  // file:// URL
  if (source.startsWith('file://')) {
    let filePath: string
    try {
      filePath = fileURLToPath(source)
    } catch (cause) {
      imageError(cause, `无法解析 file:// 路径：${source}`)
    }
    return readLocalImage(filePath)
  }

  // HTTP(S) URL
  if (/^https?:\/\//i.test(source)) {
    return downloadRemoteImage(source, options)
  }

  // Local file path (absolute or relative to the process cwd)
  return readLocalImage(resolve(source), source)
}

/** Read and base64-encode a local image file with friendly failures. */
async function readLocalImage(
  filePath: string,
  originalSource?: string,
): Promise<ParsedImage> {
  let buffer: Buffer
  try {
    buffer = await readFile(filePath)
  } catch (cause) {
    const hint =
      originalSource !== undefined && !isAbsolute(originalSource)
        ? `相对路径按进程当前工作目录解析（${process.cwd()}）。请改用绝对路径，或在文件名前加 ./。`
        : `请确认文件存在且路径正确。`
    imageError(
      cause,
      `读取图片文件失败：${filePath}（${messageOf(cause)}）。${hint}`,
    )
  }
  const ext = extname(filePath).toLowerCase()
  const mimeType = EXT_MIME_MAP[ext] || 'image/png'
  return { base64Data: buffer.toString('base64'), mimeType }
}

/** Download a remote image with size guard, timeout, and retry. */
async function downloadRemoteImage(
  source: string,
  options: ParseImageSourceOptions,
): Promise<ParsedImage> {
  const maxBytes = options.maxBytes ?? 20 * 1024 * 1024
  let response: Response
  try {
    response = await fetchWithRetry(
      source,
      { headers: { Accept: 'image/*' } },
      {
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries,
        retryDelay: options.retryDelay,
        signal: options.signal,
      },
    )
  } catch (error) {
    imageError(error, `下载图片失败：${source}（${messageOf(error)}）`)
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    imageError(
      null,
      `下载图片失败：HTTP ${response.status}（${source}）`,
    )
  }
  const contentType = response.headers.get('content-type') || 'image/png'
  const mimeType = contentType.split(';')[0].trim()
  if (!mimeType.startsWith('image/')) {
    await response.body?.cancel().catch(() => undefined)
    imageError(
      null,
      `URL 不是图片（content-type: ${mimeType || 'unknown'}）：${source}`,
    )
  }
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    imageError(
      null,
      `图片超过最大下载大小（${declaredLength} > ${maxBytes} bytes）：${source}`,
    )
  }

  const reader = response.body?.getReader()
  if (!reader) {
    let arrayBuffer: ArrayBuffer
    try {
      arrayBuffer = await response.arrayBuffer()
    } catch (error) {
      imageError(error, `下载图片失败：${source}（${messageOf(error)}）`)
    }
    if (arrayBuffer.byteLength > maxBytes) {
      imageError(
        null,
        `图片超过最大下载大小（${arrayBuffer.byteLength} > ${maxBytes} bytes）：${source}`,
      )
    }
    return { base64Data: Buffer.from(arrayBuffer).toString('base64'), mimeType }
  }

  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    let chunk: { done: boolean; value: Uint8Array }
    try {
      chunk = (await reader.read()) as { done: boolean; value: Uint8Array }
    } catch (error) {
      imageError(error, `下载图片中断：${source}（${messageOf(error)}）`)
    }
    const { done, value } = chunk
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      imageError(
        null,
        `图片超过最大下载大小（${total} > ${maxBytes} bytes）：${source}`,
      )
    }
    chunks.push(value)
  }

  const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))
  return { base64Data: buffer.toString('base64'), mimeType }
}

/** Warn only once per process about a broken sharp install. */
let sharpWarningShown = false

/**
 * Preprocess an image: resize if exceeds maxDimension, convert to JPEG.
 *
 * Uses `sharp` for high-performance image manipulation.
 * Falls back to original data if sharp is unavailable or processing fails
 * (warning is emitted only once, not per image, to avoid log spam).
 *
 * @param base64Data - Original base64 image data.
 * @param mimeType - Original MIME type.
 * @param maxDimension - Maximum width/height in pixels.
 * @param jpegQuality - JPEG compression quality (1-100).
 * @returns Processed [base64Data, mimeType] tuple.
 */
export async function preprocessImage(
  base64Data: string,
  mimeType: string,
  maxDimension: number,
  jpegQuality: number,
): Promise<[string, string]> {
  try {
    // Dynamic import so plugin works even if sharp is not installed
    const sharp = (await import('sharp')).default
    const inputBuffer = Buffer.from(base64Data, 'base64')

    const pipeline = sharp(inputBuffer).resize({
      width: maxDimension,
      height: maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
    })

    // Convert to JPEG for consistent quality/size ratio
    const outputBuffer = await pipeline
      .jpeg({ quality: jpegQuality })
      .toBuffer()

    return [outputBuffer.toString('base64'), 'image/jpeg']
  } catch (error) {
    if (!sharpWarningShown) {
      sharpWarningShown = true
      console.warn(
        '[deepeye-vision] sharp is unavailable or preprocessing failed; images will be sent ' +
          'unresized/original. Run `pnpm install` in the plugin directory to enable resizing. Detail:',
        error,
      )
    }
    // Fallback: return original if processing fails
    return [base64Data, mimeType]
  }
}

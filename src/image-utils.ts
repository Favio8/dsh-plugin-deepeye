/**
 * Image loading and preprocessing utilities.
 *
 * Handles three image source types: local file path, HTTP(S) URL,
 * and base64 data URI. Preprocessing resizes large images and
 * converts to JPEG for optimal API token usage.
 */
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'

/** Result of parsing an image source. */
export interface ParsedImage {
  base64Data: string
  mimeType: string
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

/**
 * Parse an image source string into base64 data + MIME type.
 *
 * Supports:
 * - Local file paths (absolute or relative to cwd)
 * - http(s):// URLs
 * - data:image/...;base64,... data URIs
 */
export async function parseImageSource(source: string): Promise<ParsedImage> {
  // Data URI
  if (source.startsWith('data:')) {
    const match = source.match(/^data:([^;]+);base64,(.+)$/)
    if (!match) {
      throw new Error('Invalid data URI format')
    }
    return { mimeType: match[1], base64Data: match[2] }
  }

  // HTTP(S) URL
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source)
    if (!response.ok) {
      throw new Error(`Failed to fetch image: HTTP ${response.status}`)
    }
    const contentType = response.headers.get('content-type') || 'image/png'
    const mimeType = contentType.split(';')[0].trim()
    const arrayBuffer = await response.arrayBuffer()
    const base64Data = Buffer.from(arrayBuffer).toString('base64')
    return { base64Data, mimeType }
  }

  // Local file path
  const filePath = resolve(source)
  const buffer = await readFile(filePath)
  const ext = extname(filePath).toLowerCase()
  const mimeType = EXT_MIME_MAP[ext] || 'image/png'
  return { base64Data: buffer.toString('base64'), mimeType }
}

/**
 * Preprocess an image: resize if exceeds maxDimension, convert to JPEG.
 *
 * Uses `sharp` for high-performance image manipulation.
 * Falls back to original data if sharp is unavailable or processing fails.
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
  } catch {
    // Fallback: return original if processing fails
    return [base64Data, mimeType]
  }
}

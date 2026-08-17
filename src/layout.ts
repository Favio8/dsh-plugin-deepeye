/**
 * Robust JSON extraction for layout analysis responses.
 *
 * Vision models often wrap the requested JSON in prose or a markdown fence.
 * This tries, in order: fenced code blocks → the outermost balanced `{…}`
 * region → the first `{…}` span. Only when every candidate fails to parse
 * does it raise a classified `layout` VisionError with a helpful snippet.
 */
import { VisionError } from './errors.ts'

const SNIPPET_LIMIT = 300

/** All fenced code blocks in the response, in order. */
function fencedCandidates(text: string): string[] {
  const matches = text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)
  return [...matches].map((m) => m[1].trim()).filter(Boolean)
}

/**
 * The outermost balanced `{…}` region of the text, or null.
 * Handles nested braces so the whole object is captured.
 */
function outerBracedRegion(text: string): string | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

/**
 * Extract and parse the layout JSON from a model response.
 *
 * @throws VisionError('layout') when no parseable JSON can be found.
 */
export function extractLayoutJson(text: string): unknown {
  const candidates: string[] = [...fencedCandidates(text)]
  const outer = outerBracedRegion(text)
  if (outer !== null) candidates.push(outer)

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown
      // Reject scalar/array JSON that cannot be a UI layout object.
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        continue
      }
      return parsed
    } catch {
      // try the next candidate
    }
  }

  const snippet = text.trim().slice(0, SNIPPET_LIMIT)
  throw new VisionError(
    'layout',
    `布局分析失败：模型未返回有效的布局 JSON 对象。\n模型原始返回（前 ${SNIPPET_LIMIT} 字）：\n${snippet}`,
  )
}

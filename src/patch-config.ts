/**
 * Config write-back routing for the deepeye-vision patch entry.
 *
 * Reads/writes the `deepeye-vision` config section in the web profile's
 * user patch layer (`$DSH_HOME/profiles/web/cordis.patch.yml`), using the
 * same line-level editing pattern as plugin-console: only the target entry
 * block is touched; comments and unrelated entries are preserved verbatim.
 * The profile patch layer is config-HMR watched, so a successful write
 * takes effect live (no restart).
 *
 * The loader merges bundle-layer patch entries (which insert the plugin)
 * with this user-patch layer by entry id; a top-level
 * `- id: deepeye-vision` entry here therefore acts as the config override
 * the settings card edits.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveDshHome } from './config.ts'

/** Loader entry id this plugin registers under. */
export const DEEPEYE_PATCH_ID = 'deepeye-vision'

/** Profile whose patch layer holds the deepeye-vision config override. */
export const DEEPEYE_PATCH_PROFILE = 'web'

/** Path of the target profile's cordis.patch.yml. */
export function profilePatchPath(): string {
  return join(resolveDshHome(), 'profiles', DEEPEYE_PATCH_PROFILE, 'cordis.patch.yml')
}

/** The deepeye-vision config subtree as a plain key-value map. */
export interface DeepeyePatchConfig {
  provider?: string
  apiKey?: string
  apiKeyEnv?: string
  baseUrl?: string
  model?: string
  cacheEnabled?: boolean
  cacheMaxSize?: number
  maxImageDimension?: number
  jpegQuality?: number
  maxTokens?: number
  pasteCompat?: string
  [key: string]: string | number | boolean | undefined
}

/** One parsed line inside the config subtree. */
interface ConfigToken {
  /** 'key' = `key: value` line; 'other' = comment/blank/unknown, kept as-is. */
  kind: 'key' | 'other'
  /** Original line text (without trailing newline). */
  line: string
  /** Key name (kind === 'key'). */
  key?: string
  /** Raw value text after the colon (kind === 'key'). */
  raw?: string
}

interface PatchEntry {
  /** Index of the `- id: deepeye-vision` line. */
  entryIndex: number
  /** Index of the `config:` line, or -1. */
  configIndex: number
  /** Whitespace before `-` on the entry line. */
  entryIndent: string
  /** Whitespace before `config:`. */
  configIndent: string
  /** Parsed tokens of the config subtree (configIndex+1 .. blockEnd). */
  tokens: ConfigToken[]
  /** One past the last line of the entry block. */
  blockEnd: number
}

/** Coerce a raw YAML scalar value to its JS counterpart. */
function coerceScalar(raw: string): string | number | boolean {
  const value = raw.replace(/^["']|["']$/g, '')
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  return value
}

/** Serialize a JS scalar back to a safe YAML scalar. */
function yamlScalar(value: string | number | boolean): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (value === '') return "''"
  // Plain-safe: alnum + [._/-], not starting with a YAML special character,
  // and not an ambiguous boolean/null word (YAML 1.1 `yes`/`on`/...).
  if (/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) && !/^(on|off|yes|no|true|false|null|~)$/i.test(value)) {
    return value
  }
  // JSON double-quoted strings are valid YAML scalars and escape safely.
  return JSON.stringify(value)
}

/** Locate the top-level `- id: deepeye-vision` entry and its config block. */
function findPatchEntry(lines: string[]): PatchEntry | null {
  let entryIndex = -1
  for (let i = 0; i < lines.length; i += 1) {
    // Top-level only: `- id:` at column 0 (insert-row ids are indented, so
    // the anchored `^- id:` regex does not match them).
    const match = /^- id:\s*(.+?)\s*$/.exec(lines[i]!)
    if (match === null) continue
    if (match[1] === DEEPEYE_PATCH_ID) {
      entryIndex = i
      break
    }
  }
  if (entryIndex === -1) return null

  const entryIndent = /^(\s*)/.exec(lines[entryIndex]!)?.[1] ?? ''
  let configIndex = -1
  let configIndent = ''
  for (let i = entryIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]!
    if (line.trim() === '') continue
    if (line.trimStart().startsWith('- id:') && line.startsWith(entryIndent)) break
    const match = /^(\s*)config:\s*(#.*)?$/.exec(line)
    if (match !== null) {
      configIndex = i
      configIndent = match[1]!
      break
    }
  }

  const tokens: ConfigToken[] = []
  let blockEnd = configIndex === -1 ? entryIndex + 1 : configIndex + 1
  if (configIndex !== -1) {
    for (let i = configIndex + 1; i < lines.length; i += 1) {
      const line = lines[i]!
      if (line.trim() === '') {
        tokens.push({ kind: 'other', line })
        blockEnd = i + 1
        continue
      }
      if (/^(\s*)- id:/.test(line) && line.startsWith(entryIndent)) break
      const indent = /^(\s*)/.exec(line)?.[1] ?? ''
      if (indent.length <= configIndent.length) break
      const keyMatch = /^(\s*)([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
      if (keyMatch !== null) {
        tokens.push({ kind: 'key', line, key: keyMatch[2], raw: keyMatch[3] })
      } else {
        tokens.push({ kind: 'other', line })
      }
      blockEnd = i + 1
    }
  }
  return { entryIndex, configIndex, entryIndent, configIndent, tokens, blockEnd }
}

/**
 * Read the current `deepeye-vision` config override from the profile patch.
 * Returns an empty object when the entry is absent or the file is missing.
 */
export function readDeepeyePatchConfig(): DeepeyePatchConfig {
  let lines: string[]
  try {
    lines = readFileSync(profilePatchPath(), 'utf8').split('\n')
  } catch {
    return {}
  }
  const entry = findPatchEntry(lines)
  if (entry === null) return {}
  const config: DeepeyePatchConfig = {}
  for (const token of entry.tokens) {
    if (token.kind !== 'key' || token.key === undefined) continue
    config[token.key] = coerceScalar(token.raw ?? '')
  }
  return config
}

/**
 * Merge a partial config into the `deepeye-vision` patch entry and write it
 * back. Keys present in `partial` are (re)written; other keys keep their raw
 * text (including `!!js` expressions); comments and unrelated entries are
 * preserved. Missing entry → appended at the end of the file.
 */
export function writeDeepeyePatchConfig(partial: DeepeyePatchConfig): void {
  const file = profilePatchPath()
  // Ensure the profile directory exists (fresh DSH_HOME / first write).
  mkdirSync(dirname(file), { recursive: true })
  let content: string
  try {
    content = readFileSync(file, 'utf8')
  } catch {
    content = ''
  }
  const lines = content.split('\n')
  const entry = findPatchEntry(lines)

  // Order: existing keys first (in file order), then new keys from partial.
  const merged: Array<{ key: string; raw: string }> = []
  const existingKeys = new Set<string>()
  if (entry !== null) {
    for (const token of entry.tokens) {
      if (token.kind !== 'key' || token.key === undefined) continue
      existingKeys.add(token.key)
      merged.push({ key: token.key, raw: token.raw ?? '' })
    }
  }
  for (const [key, value] of Object.entries(partial)) {
    if (value === undefined || value === null) continue
    const index = merged.findIndex(item => item.key === key)
    if (index !== -1) {
      merged[index] = { key, raw: yamlScalar(value) }
    } else {
      merged.push({ key, raw: yamlScalar(value) })
    }
  }

  const keyIndent = entry !== null && entry.configIndex !== -1
    ? `${entry.configIndent}  `
    : '    '
  const configLine = entry !== null && entry.configIndex !== -1
    ? lines[entry.configIndex]!
    : '  config:'
  const keyLines = merged.map(item => `${keyIndent}${item.key}: ${item.raw}`)

  if (entry === null) {
    // No entry yet: append a fresh top-level override entry. Existing
    // content is preserved (only a standalone `[]` document line is dropped);
    // blank-line runs are collapsed so the file stays a single YAML document.
    const text = lines
      .map(line => line.trim() === '[]' ? '' : line)
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd()
    const block = [
      '',
      `- id: ${DEEPEYE_PATCH_ID}`,
      configLine,
      ...keyLines,
    ]
    writeFileSync(file, `${text}${text.length > 0 ? '\n' : ''}${block.join('\n')}\n`)
    console.log(`[deepeye-vision] created patch entry ${DEEPEYE_PATCH_ID} in ${file}`)
    return
  }

  // Rebuild the entry block: walk the original block lines in order,
  // replacing `key: value` lines whose key is being merged, keeping all
  // other lines (comments, blanks, `!!js` expressions) verbatim, then
  // appending newly added keys at the end of the block.
  const mergedMap = new Map(merged.map(item => [item.key, item.raw]))
  const rebuilt: string[] = [lines[entry.entryIndex]!, configLine]
  for (let i = entry.entryIndex + 1; i < entry.blockEnd; i += 1) {
    if (i === entry.configIndex) continue
    const line = lines[i]!
    const keyMatch = /^(\s*)([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    const key = keyMatch?.[2]
    if (key !== undefined && mergedMap.has(key)) {
      rebuilt.push(`${keyMatch![1]}${key}: ${mergedMap.get(key)}`)
    } else {
      rebuilt.push(line)
    }
  }
  for (const item of merged) {
    if (!existingKeys.has(item.key)) {
      rebuilt.push(`${keyIndent}${item.key}: ${item.raw}`)
    }
  }

  const out = [...lines.slice(0, entry.entryIndex), ...rebuilt, ...lines.slice(entry.blockEnd)]
  writeFileSync(file, `${out.join('\n').trimEnd()}\n`)
  console.log(`[deepeye-vision] wrote patch config to ${file}`)
}

/**
 * Dynamic vision-model discovery (t6).
 *
 * Discovery chain for the settings card's model dropdown:
 *   1. Read the user-configured providers from `$DSH_HOME/settings.yaml`
 *      (`llm-pi-ai.providers` section — the same routes the LLM router
 *      serves).
 *   2. For each provider, resolve its multimodal (input contains image)
 *      models:
 *        a. pi-ai built-in route → read the installed pi-ai catalog data
 *           (`@earendil-works/pi-ai` `dist/providers/data/<provider>.json`,
 *           located from the dsh installation), filtered by `input`
 *           containing `image`. Authoritative, no network.
 *        b. Known provider with a built-in manifest mapping → the static
 *           manifest's entries for that backend.
 *        c. Custom/unknown provider with a `baseURL` → best-effort
 *           `GET {baseURL}/models` (OpenAI-compatible listing); image
 *           support is unknowable from the listing, so entries are marked
 *           `modality: 'unknown'`.
 *   3. Total failure (no settings, no catalog, no listing) → fall back to
 *      the static 17-item manifest.
 *
 * Response fields stay compatible with the card contract
 * (id/label/provider/baseUrl/backend/free/notes, plus providerLabel for
 * grouping).
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { resolveDshHome } from './config.ts'
import { VISION_MODEL_MANIFEST, type VisionModelEntry } from './models.ts'

/** One user-configured provider route (`llm-pi-ai.providers.<id>`). */
export interface ConfiguredProvider {
  /** Provider route key (the `providers` dict key). */
  id: string
  /** Credential env-var reference; the key may live in .credentials.yaml. */
  apiKeyEnv?: string
  /** Endpoint override for custom routes. */
  baseURL?: string
  /** Display name for selectors. */
  displayName?: string
}

/** Path of the DSH user settings file. */
export function settingsFilePath(): string {
  return join(resolveDshHome(), 'settings.yaml')
}

/**
 * Minimal line-level YAML reader for the `llm-pi-ai.providers` section of
 * settings.yaml. The file is maintained by the DSH settings UI and the
 * section shape is controlled (block-style maps of scalar values), so a
 * full YAML dependency is unnecessary. Handles comments, blank lines,
 * indentation, and quoted scalar values; anything else is ignored.
 */
export function readConfiguredProviders(filePath?: string): ConfiguredProvider[] {
  const file = filePath ?? settingsFilePath()
  let lines: string[]
  try {
    lines = readFileSync(file, 'utf8').split('\n')
  } catch {
    return []
  }
  const providers: ConfiguredProvider[] = []
  let section: 'llm-pi-ai' | 'providers' | null = null
  let providerIndent = -1
  let current: ConfiguredProvider | null = null

  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trimEnd()
    if (line.trim() === '') continue
    const indent = line.length - line.trimStart().length
    const text = line.trim()

    if (indent === 0) {
      // Top-level key: only `llm-pi-ai:` opens the section; others reset.
      section = text === 'llm-pi-ai:' ? 'llm-pi-ai' : null
      current = null
      continue
    }
    if (section === 'llm-pi-ai' && /^providers:\s*$/.test(text)) {
      section = 'providers'
      providerIndent = -1
      current = null
      continue
    }
    if (section !== 'providers') continue

    const keyMatch = /^([A-Za-z0-9._-]+):\s*(.*)$/.exec(text)
    if (keyMatch === null) continue
    const key = keyMatch[1]!
    const value = keyMatch[2]!.trim()

    if (indent <= providerIndent || providerIndent === -1) {
      // A provider entry line: `id:` (no inline value).
      if (value !== '') continue
      providerIndent = indent
      current = { id: key }
      providers.push(current)
      continue
    }
    // Provider sub-key (apiKeyEnv / baseURL / displayName / ...).
    if (current !== null && (key === 'apiKeyEnv' || key === 'baseURL' || key === 'displayName')) {
      current[key] = stripQuotes(value)
    }
  }
  return providers
}

/** Strip one layer of matching single/double quotes. */
function stripQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0]!
    const last = value[value.length - 1]!
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1)
    }
  }
  return value
}

const PI_AI_DATA_REL = join('@earendil-works', 'pi-ai', 'dist', 'providers', 'data')

/**
 * Locate the installed pi-ai catalog data directory. Strategies in order:
 *   1. `DEEPEYE_PI_AI_DATA` env override (deployments/tests with a custom
 *      pi-ai location)
 *   2. npm global install (Windows: %APPDATA%\npm\node_modules) — dsh's own
 *      dependency tree, and the flat global layout
 *   3. profile node_modules (hoisted layout)
 *   4. createRequire resolution against the profile (pnpm layouts)
 * Returns null when pi-ai is not installed anywhere reachable.
 */
export function findPiAiDataDir(): string | null {
  const override = process.env.DEEPEYE_PI_AI_DATA
  if (override !== undefined && override !== '') {
    return existsSync(override) ? override : null
  }
  const candidates: string[] = []
  const appdata = process.env.APPDATA
  if (appdata !== undefined && appdata !== '') {
    candidates.push(join(appdata, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', PI_AI_DATA_REL))
    candidates.push(join(appdata, 'npm', 'node_modules', PI_AI_DATA_REL))
  }
  candidates.push(join(resolveDshHome(), 'profiles', 'web', 'node_modules', PI_AI_DATA_REL))
  const hit = candidates.find(dir => existsSync(dir))
  if (hit !== undefined) return hit
  try {
    const require = createRequire(import.meta.url)
    const resolved = require.resolve('@earendil-works/pi-ai/package.json', {
      paths: [join(resolveDshHome(), 'profiles', 'web', 'node_modules')],
    })
    const dataDir = join(dirname(resolved), 'dist', 'providers', 'data')
    return existsSync(dataDir) ? dataDir : null
  } catch {
    return null
  }
}

/** Catalog model shape (subset of the pi-ai provider data). */
interface CatalogModel {
  id: string
  name?: string
  api?: string
  baseUrl?: string
  input?: string[]
}

/**
 * Read one provider's catalog and filter models whose `input` includes
 * `image`. Returns null when the provider has no catalog file or none of
 * its models is vision-capable.
 */
export function readCatalogVisionModels(providerId: string, dataDir?: string): VisionModelEntry[] | null {
  const dir = dataDir ?? findPiAiDataDir()
  if (dir === null) return null
  const file = join(dir, `${providerId}.json`)
  if (!existsSync(file)) return null
  try {
    const catalog = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, CatalogModel>>
    const entries: VisionModelEntry[] = []
    for (const [api, models] of Object.entries(catalog)) {
      for (const model of Object.values(models)) {
        if (!Array.isArray(model.input) || !model.input.includes('image')) continue
        entries.push({
          id: model.id,
          label: model.name ?? model.id,
          provider: providerId,
          baseUrl: model.baseUrl ?? '',
          backend: providerId,
          modality: 'image',
          api,
          notes: api !== 'openai-completions'
            ? `协议 ${api}（非 OpenAI 兼容端点，需对应适配器）`
            : undefined,
        })
      }
    }
    return entries.length > 0 ? entries : null
  } catch {
    return null
  }
}

/** Friendly display name for known provider routes. */
function friendlyProviderName(id: string): string {
  const known: Record<string, string> = {
    'opencode-go': 'OpenCode Go',
    zhipu: '智谱 GLM',
    bigmodel: '智谱 GLM',
    openai: 'OpenAI',
    gemini: 'Gemini',
    anthropic: 'Anthropic',
    moonshotai: 'Moonshot AI',
    deepseek: 'DeepSeek',
    groq: 'Groq',
  }
  return known[id] ?? id
}

/**
 * Best-effort `GET {baseURL}/models` listing for custom/unknown providers
 * (OpenAI-compatible shape). Image support is not disclosed by listings,
 * so entries carry `modality: 'unknown'`. Failures return [].
 */
export async function fetchProviderModels(provider: ConfiguredProvider): Promise<VisionModelEntry[]> {
  const base = (provider.baseURL ?? '').trim().replace(/\/+$/, '')
  if (base === '') return []
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4000)
  try {
    const response = await fetch(`${base}/models`, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) return []
    const body = await response.json() as { data?: Array<{ id?: unknown }> }
    const data = Array.isArray(body.data) ? body.data : []
    return data
      .filter((entry): entry is { id: string } => typeof entry.id === 'string' && entry.id !== '')
      .map(entry => ({
        id: entry.id,
        label: entry.id,
        provider: provider.id,
        baseUrl: base,
        backend: provider.id,
        modality: 'unknown' as const,
        notes: '自动发现：图像支持未知',
      }))
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

/** Per-provider discovery status (diagnostics for the card). */
export interface ProviderDiscoveryRow {
  id: string
  displayName?: string
  status: 'catalog' | 'builtin' | 'listing' | 'failed' | 'skipped'
}

/** Result of the model discovery chain. */
export interface ModelDiscoveryResult {
  models: VisionModelEntry[]
  /** 'discovery' = dynamic chain produced entries; 'static' = fallback. */
  source: 'discovery' | 'static'
  providers: ProviderDiscoveryRow[]
}

/** Run the discovery chain over the configured providers. */
export async function discoverFromProviders(providers: ConfiguredProvider[]): Promise<ModelDiscoveryResult> {
  const dataDir = findPiAiDataDir()
  const models: VisionModelEntry[] = []
  const rows: ProviderDiscoveryRow[] = []

  for (const provider of providers) {
    // a. pi-ai built-in route → catalog data (authoritative, no network).
    const catalog = dataDir !== null ? readCatalogVisionModels(provider.id, dataDir) : null
    if (catalog !== null) {
      const label = provider.displayName ?? friendlyProviderName(provider.id)
      for (const entry of catalog) entry.providerLabel = label
      models.push(...catalog)
      rows.push({ id: provider.id, displayName: label, status: 'catalog' })
      continue
    }
    // b. Known provider covered by the static manifest → builtin mapping.
    const builtin = VISION_MODEL_MANIFEST.filter(entry => entry.backend === provider.id)
    if (builtin.length > 0) {
      models.push(...builtin)
      rows.push({ id: provider.id, displayName: provider.displayName ?? friendlyProviderName(provider.id), status: 'builtin' })
      continue
    }
    // c. Custom/unknown provider → best-effort endpoint listing.
    if (provider.baseURL !== undefined && provider.baseURL.trim() !== '') {
      const listed = await fetchProviderModels(provider)
      if (listed.length > 0) {
        models.push(...listed)
        rows.push({ id: provider.id, displayName: provider.displayName ?? provider.id, status: 'listing' })
      } else {
        rows.push({ id: provider.id, displayName: provider.displayName ?? provider.id, status: 'failed' })
      }
      continue
    }
    rows.push({ id: provider.id, displayName: provider.displayName ?? provider.id, status: 'skipped' })
  }

  if (models.length > 0) {
    return { models, source: 'discovery', providers: rows }
  }
  // Total failure → static manifest fallback.
  return { models: VISION_MODEL_MANIFEST, source: 'static', providers: rows }
}

const CACHE_TTL_MS = 60_000
let cache: { at: number; result: ModelDiscoveryResult } | null = null

/** Clear the in-memory discovery cache (tests / settings edits). */
export function clearDiscoveryCache(): void {
  cache = null
}

/**
 * Main discovery entry: configured providers → multimodal models, with a
 * 60s in-memory cache. Falls back to the static manifest when the dynamic
 * chain produces nothing.
 */
export async function discoverVisionModels(now: number = Date.now()): Promise<ModelDiscoveryResult> {
  if (cache !== null && now - cache.at < CACHE_TTL_MS) {
    return cache.result
  }
  const result = await discoverFromProviders(readConfiguredProviders())
  cache = { at: now, result }
  return result
}

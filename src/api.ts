/**
 * Settings-card API (Node half).
 *
 * HTTP surface for the DeepEye settings card:
 *   GET  /api/deepeye-vision/config   — current patch config + key source
 *   POST /api/deepeye-vision/config   — merge-write config back to the
 *                                       profile patch layer (live via HMR)
 *   GET  /api/deepeye-vision/models   — static vision model manifest
 *
 * Credentials are never exposed: `apiKey` is redacted to `apiKeySet` and the
 * resolved key source is reported without the key itself.
 */
import { resolveApiKeySource, type ApiKeySource, type DeepeyeProvider } from './config.ts'
import { discoverVisionModels, readConfiguredProviders, type ModelDiscoveryResult } from './discovery.ts'
import {
  DEFAULT_VISION_MODEL,
  type VisionModelEntry,
} from './models.ts'
import {
  DEEPEYE_PATCH_PROFILE,
  readDeepeyePatchConfig,
  writeDeepeyePatchConfig,
  type DeepeyePatchConfig,
} from './patch-config.ts'

/** Config keys the card is allowed to write back (Config schema surface). */
const WRITABLE_KEYS = new Set([
  'provider', 'apiKey', 'apiKeyEnv', 'baseUrl', 'model',
  'cacheEnabled', 'cacheMaxSize', 'maxImageDimension', 'jpegQuality',
  'maxTokens', 'pasteCompat',
])

/** Native deepeye providers (Config schema values). */
const PROVIDERS = new Set(['openai', 'gemini', 'custom'])
const PASTE_MODES = new Set(['off', 'auto', 'force'])

/** Config view returned to the card: `apiKey` redacted to `apiKeySet`. */
export type VisionCardConfigView = Omit<DeepeyePatchConfig, 'apiKey'> & { apiKeySet: boolean }

function toView(config: DeepeyePatchConfig): VisionCardConfigView {
  const { apiKey, ...rest } = config
  return { ...rest, apiKeySet: typeof apiKey === 'string' && apiKey.length > 0 }
}

function effectiveProvider(config: DeepeyePatchConfig): DeepeyeProvider {
  return (config.provider as DeepeyeProvider | undefined) ?? 'openai'
}

function effectiveKeySource(config: DeepeyePatchConfig): ApiKeySource {
  return resolveApiKeySource({
    apiKey: typeof config.apiKey === 'string' ? config.apiKey : '',
    apiKeyEnv: typeof config.apiKeyEnv === 'string' ? config.apiKeyEnv : '',
    provider: effectiveProvider(config),
  })
}

/** Settings-card API: config read/write routing + model discovery. */
export interface VisionCardApi {
  /** Read the current patch config (key redacted) + key source. */
  readConfig(): { config: VisionCardConfigView; keySource: ApiKeySource; profile: string }
  /** Merge-write a partial config to the profile patch layer. */
  writeConfig(partial: DeepeyePatchConfig): { config: VisionCardConfigView; keySource: ApiKeySource; profile: string }
  /** List vision models: dynamic discovery with static fallback. */
  listModels(): Promise<{
    default: string
    models: VisionModelEntry[]
    source: ModelDiscoveryResult['source']
    providers: ModelDiscoveryResult['providers']
  }>
}

/** Build the settings-card API against the live profile patch layer. */
export function createVisionCardApi(): VisionCardApi {
  const snapshot = (): { config: VisionCardConfigView; keySource: ApiKeySource; profile: string } => {
    const config = readDeepeyePatchConfig()
    return { config: toView(config), keySource: effectiveKeySource(config), profile: DEEPEYE_PATCH_PROFILE }
  }
  return {
    readConfig: snapshot,
    writeConfig(partial: DeepeyePatchConfig): ReturnType<VisionCardApi['readConfig']> {
      writeDeepeyePatchConfig(partial)
      return snapshot()
    },
    async listModels() {
      const { models, source, providers } = await discoverVisionModels()
      return { default: DEFAULT_VISION_MODEL, models, source, providers }
    },
  }
}

/** Minimal Node http req/res shapes used by the webServer route. */
export interface HttpReqLike {
  url?: string
  method?: string
  on?(event: 'data' | 'end', cb: (chunk: Buffer) => void): void
}
export interface HttpResLike {
  statusCode: number
  setHeader(key: string, value: string): void
  end(body: string): void
}

/** Collect the request body (plugin-console compatible chunk pattern). */
function readBody(req: HttpReqLike): Promise<string> {
  return new Promise((resolveBody) => {
    if (req.on === undefined) {
      resolveBody('')
      return
    }
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
    req.on('end', () => { resolveBody(body) })
  })
}

/** Build the HTTP handler for the `/api/deepeye-vision` prefix route. */
export function createVisionCardHandler(api: VisionCardApi) {
  return async (req: HttpReqLike, res: HttpResLike): Promise<void> => {
    const json = (status: number, body: unknown): void => {
      res.statusCode = status
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(body))
    }
    const method = req.method ?? 'GET'
    const path = (req.url ?? '/').split('?')[0] ?? '/'
    try {
      // GET /config — current patch config (apiKey redacted) + key source
      if (method === 'GET' && (path === '/api/deepeye-vision/config' || path === '/api/deepeye-vision/config/')) {
        json(200, { ok: true, ...api.readConfig() })
        return
      }
      // POST /config — merge-write config to the profile patch layer
      if (method === 'POST' && (path === '/api/deepeye-vision/config' || path === '/api/deepeye-vision/config/')) {
        const body = await readBody(req)
        let parsed: { config?: unknown }
        try {
          parsed = JSON.parse(body || '{}') as { config?: unknown }
        } catch {
          json(400, { ok: false, message: 'invalid JSON body' })
          return
        }
        if (typeof parsed.config !== 'object' || parsed.config === null || Array.isArray(parsed.config)) {
          json(400, { ok: false, message: 'body.config must be an object' })
          return
        }
        const partial: DeepeyePatchConfig = {}
        /** Non-native provider the card asked for (annotation + semantics). */
        let requestedProvider: string | null = null
        for (const [key, value] of Object.entries(parsed.config)) {
          if (!WRITABLE_KEYS.has(key)) continue
          if (key === 'provider') {
            const provider = String(value).trim()
            if (provider === '') {
              json(400, { ok: false, message: 'provider must be a non-empty string' })
              return
            }
            if (PROVIDERS.has(provider)) {
              partial.provider = provider
              continue
            }
            // Relaxed acceptance: any non-empty provider id is allowed —
            // the native three, ids from the dynamic discovery list
            // (llm-pi-ai.providers), or user-typed ids. The deepeye adapter
            // always speaks OpenAI-compatible protocols, so a non-native
            // provider is persisted as 'custom' + the card's baseUrl; the
            // response annotates the resolution for the card's info line.
            partial.provider = 'custom'
            requestedProvider = provider
            continue
          }
          if (key === 'pasteCompat' && !PASTE_MODES.has(String(value))) {
            json(400, { ok: false, message: `pasteCompat must be one of: ${[...PASTE_MODES].join(', ')}` })
            return
          }
          if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
            partial[key] = value
          }
        }
        // apiKeyEnv semantics follow the provider: a configured llm-pi-ai
        // provider that the card did not explicitly credential keeps its
        // route's credential reference so the endpoint stays serviceable.
        let providerInfo: { requested: string; persisted: string; kind: 'native' | 'configured' | 'unknown' } | null = null
        if (requestedProvider !== null) {
          const configured = readConfiguredProviders()
          const match = configured.find(entry => entry.id === requestedProvider)
          const kind = match !== undefined ? 'configured' : 'unknown'
          if (match !== undefined && !('apiKeyEnv' in partial) && match.apiKeyEnv !== undefined) {
            partial.apiKeyEnv = match.apiKeyEnv
          }
          providerInfo = { requested: requestedProvider, persisted: 'custom', kind }
        }
        const result = api.writeConfig(partial)
        const providerNote = providerInfo === null
          ? null
          : providerInfo.kind === 'configured'
            ? `供应商 ${providerInfo.requested} 已按 OpenAI 兼容端点（custom）落盘，凭据引用 ${partial.apiKeyEnv ?? '（未配置）'}`
            : `未知供应商 ${providerInfo.requested}：已按 custom 落盘，请确认 baseUrl 与 apiKeyEnv`
        json(200, { ok: true, ...result, live: true, providerInfo, providerNote })
        return
      }
      // GET /models — vision model list: dynamic discovery + static fallback
      if (method === 'GET' && (path === '/api/deepeye-vision/models' || path === '/api/deepeye-vision/models/')) {
        json(200, { ok: true, ...(await api.listModels()) })
        return
      }
      json(404, { ok: false, message: 'not found' })
    } catch (error) {
      json(500, { ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }
}

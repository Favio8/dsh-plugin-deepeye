/**
 * Settings-card API (Node half).
 *
 * HTTP surface for the DeepEye settings card:
 *   GET  /api/deepeye-vision/config   — current patch config + key source
 *   POST /api/deepeye-vision/config   — merge-write config back to the
 *                                       profile patch layer (live via HMR)
 *   GET  /api/deepeye-vision/models   — vision model list (discovery + fallback)
 *   POST /api/deepeye-vision/test     — lightweight reachability probe:
 *                                       GET {effective baseUrl}/models with a
 *                                       valid key (no images, no inference)
 *
 * Provider write-back semantics:
 *   - provider='pi-ai'（引用模式）：providerId 必填（llm-pi-ai.providers
 *     路由 id）；baseUrl 不落盘（端点运行时解析：settings.yaml 路由 baseURL
 *     覆盖 > catalog 协议段 baseUrl）；apiKeyEnv 缺省继承路由凭据引用。
 *   - 非原生 provider id：落为 'custom' + 卡片 baseUrl（适配器恒走 OpenAI
 *     兼容端点），响应注解解析结果。
 *
 * Credentials are never exposed: `apiKey` is redacted to `apiKeySet` and the
 * resolved key source is reported without the key itself.
 */
import { resolveApiKey, resolveApiKeySource, type ApiKeySource, type DeepeyeProvider } from './config.ts'
import type { Config } from './config.ts'
import { discoverVisionModels, readConfiguredProviders, type ModelDiscoveryResult } from './discovery.ts'
import { resolvePiAiEndpoint, resolvePiAiKeyInfo } from './pi-ai.ts'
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
  'provider', 'providerId', 'apiKey', 'apiKeyEnv', 'baseUrl', 'model',
  'cacheEnabled', 'cacheMaxSize', 'maxImageDimension', 'jpegQuality',
  'maxTokens', 'pasteCompat',
])

/** Native deepeye providers (Config schema values). */
const PROVIDERS = new Set(['openai', 'gemini', 'custom', 'pi-ai'])
const PASTE_MODES = new Set(['off', 'auto', 'force'])

/** Config view returned to the card: `apiKey` redacted to `apiKeySet`. */
export type VisionCardConfigView = Omit<DeepeyePatchConfig, 'apiKey'> & { apiKeySet: boolean }

function toView(config: DeepeyePatchConfig): VisionCardConfigView {
  const { apiKey, ...rest } = config
  return { ...rest, apiKeySet: effectiveKeySet(config) }
}

function effectiveProvider(config: DeepeyePatchConfig): DeepeyeProvider {
  return (config.provider as DeepeyeProvider | undefined) ?? 'openai'
}

/** pi-ai 引用模式：凭据链 = 显式 apiKey → 路由 apiKeyEnv（env → 凭据）。 */
function effectiveKeySource(config: DeepeyePatchConfig): ApiKeySource {
  if (config.provider === 'pi-ai') {
    if (typeof config.apiKey === 'string' && config.apiKey !== '') return 'apiKey'
    return resolvePiAiKeyInfo({
      providerId: typeof config.providerId === 'string' ? config.providerId : '',
      apiKeyEnv: typeof config.apiKeyEnv === 'string' ? config.apiKeyEnv : '',
    }).keySource
  }
  return resolveApiKeySource({
    apiKey: typeof config.apiKey === 'string' ? config.apiKey : '',
    apiKeyEnv: typeof config.apiKeyEnv === 'string' ? config.apiKeyEnv : '',
    provider: effectiveProvider(config),
  })
}

/** 有效 key 是否已配置（apiKeySet 语义；pi-ai 走路由凭据链）。 */
function effectiveKeySet(config: DeepeyePatchConfig): boolean {
  if (config.provider === 'pi-ai') return effectiveKeySource(config) !== 'none'
  return resolveApiKey(config) !== ''
}

/** 识图测试结果（POST /test；唯一权威契约：ok 恒 true，结果看 reachable，失败 message）。 */
export interface VisionTestResult {
  /** 服务端成功处理探测请求（HTTP 层恒 200；仅内部异常为 false）。 */
  ok: boolean
  /** 端点可达且鉴权有效（2xx）。 */
  reachable: boolean
  /** 端点 HTTP 状态码（网络失败/超时为 0；本地预检失败不返回）。 */
  statusCode?: number
  /** 探测耗时（毫秒；本地预检失败不返回）。 */
  latencyMs?: number
  /** 生效 provider 值（openai / gemini / custom / pi-ai）。 */
  provider?: string
  /** pi-ai 引用模式：providerId（其他模式缺省）。 */
  providerId?: string
  /** 结果文案（成功：可达描述；失败：清晰错误）。 */
  message?: string
}

/** POST /test 探测超时（毫秒）。 */
const TEST_TIMEOUT_MS = 10_000

/** 轻量端点探测结果（GET {baseUrl}/models 的原始结果）。 */
export interface EndpointProbeResult {
  ok: boolean
  statusCode: number
  latencyMs: number
  error?: string
}

/**
 * 轻量可达性探测：GET {baseUrl}/models（带 Bearer key）。
 * 只验证端点可达 + 鉴权有效——不发送图片、不消耗推理额度。
 * 401/403 → 鉴权失败；其他非 2xx → 端点错误（附响应片段）；超时/网络 → 不可达。
 */
export async function probeVisionEndpoint(
  baseUrl: string,
  apiKey: string,
  timeoutMs: number = TEST_TIMEOUT_MS,
): Promise<EndpointProbeResult> {
  const base = baseUrl.trim().replace(/\/+$/, '')
  const started = Date.now()
  // 手动 setTimeout + AbortController（而非 AbortSignal.timeout）：内部
  // timer 保活事件循环，裸 Node 进程下挂起探测也能可靠触发超时（不静默
  // 失败）；fetch 结束后 clearTimeout 防泄漏。
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${base}/models`, {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
    })
    const latencyMs = Date.now() - started
    if (response.ok) return { ok: true, statusCode: response.status, latencyMs }
    const detail = await response.text().catch(() => '')
    const snippet = detail.slice(0, 200)
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        statusCode: response.status,
        latencyMs,
        error: `鉴权失败（HTTP ${response.status}）：API key 无效或未被授权${snippet !== '' ? `——${snippet}` : ''}`,
      }
    }
    return {
      ok: false,
      statusCode: response.status,
      latencyMs,
      error: `端点错误（HTTP ${response.status}）：${snippet !== '' ? snippet : '无响应体'}`,
    }
  } catch (error) {
    const latencyMs = Date.now() - started
    const message = error instanceof Error ? error.message : String(error)
    if (/abort|timeout/i.test(message)) {
      return {
        ok: false,
        statusCode: 0,
        latencyMs,
        error: `探测超时（${timeoutMs / 1000} 秒）——端点不可达或响应过慢（${base}/models）`,
      }
    }
    return { ok: false, statusCode: 0, latencyMs, error: `端点不可达：${message}` }
  } finally {
    clearTimeout(timer)
  }
}

/** 由 patch config 构造完整 Config（缺省键用 schema 默认值）。 */
function buildTestConfig(patch: DeepeyePatchConfig): Config {
  const str = (key: string): string => (typeof patch[key] === 'string' ? (patch[key] as string) : '')
  const num = (key: string, fallback: number): number => (typeof patch[key] === 'number' ? (patch[key] as number) : fallback)
  return {
    provider: (patch.provider as DeepeyeProvider | undefined) ?? 'openai',
    providerId: str('providerId'),
    apiKey: str('apiKey'),
    apiKeyEnv: str('apiKeyEnv'),
    baseUrl: str('baseUrl'),
    model: str('model'),
    cacheEnabled: patch.cacheEnabled === true,
    cacheMaxSize: num('cacheMaxSize', 200),
    maxImageDimension: num('maxImageDimension', 1536),
    jpegQuality: num('jpegQuality', 85),
    maxTokens: num('maxTokens', 4096),
    cacheTtlSeconds: num('cacheTtlSeconds', 24 * 60 * 60),
    requestTimeout: num('requestTimeout', 30000),
    maxRetries: num('maxRetries', 2),
    retryDelay: num('retryDelay', 1000),
    maxImageDownloadBytes: num('maxImageDownloadBytes', 20 * 1024 * 1024),
    pasteCompat: 'off',
  }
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
  /** Lightweight reachability probe: GET {effective baseUrl}/models with a valid key. */
  testVision(): Promise<VisionTestResult>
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
    async testVision(): Promise<VisionTestResult> {
      const patch = readDeepeyePatchConfig()
      const config = buildTestConfig(patch)
      const base: { provider?: string; providerId?: string } = {
        provider: config.provider,
        providerId: config.providerId !== '' ? config.providerId : undefined,
      }
      try {
        // 本地快速失败预检（零网络请求）：pi-ai 引用模式走运行时解析
        // （未知路由/纯文本模型/协议不符 → 清晰 message）。
        let baseUrl: string
        let apiKey: string
        if (config.provider === 'pi-ai') {
          const resolved = resolvePiAiEndpoint({
            providerId: config.providerId,
            model: config.model,
            apiKeyEnv: config.apiKeyEnv,
          })
          if (resolved.apiKey === '') {
            return {
              ok: true,
              reachable: false,
              ...base,
              message: `API key 未配置：供应商 '${resolved.providerId}' 的凭据链未命中` +
                `（${resolved.apiKeyEnv ?? 'apiKeyEnv'} → 环境变量 → $DSH_HOME/.credentials.yaml）——请先配置凭据`,
            }
          }
          baseUrl = resolved.baseUrl
          apiKey = resolved.apiKey
        } else if (config.provider === 'custom') {
          if (config.baseUrl.trim() === '') {
            return { ok: true, reachable: false, ...base, message: 'provider=custom 缺少 baseUrl：请填写 OpenAI 兼容端点地址' }
          }
          baseUrl = config.baseUrl
          apiKey = resolveApiKey(config)
        } else if (config.provider === 'openai') {
          baseUrl = config.baseUrl.trim() !== '' ? config.baseUrl : 'https://api.openai.com/v1'
          apiKey = resolveApiKey(config)
        } else {
          // gemini：无 OpenAI 兼容 /models 端点可探测（原生 generateContent 协议）。
          if (config.baseUrl.trim() === '') {
            return { ok: true, reachable: false, ...base, message: 'provider=gemini 未配置 baseUrl：无 OpenAI 兼容 /models 端点可探测（可改用 pi-ai/custom，或填写 OpenAI 兼容代理地址）' }
          }
          baseUrl = config.baseUrl
          apiKey = resolveApiKey(config)
        }
        if (apiKey === '') {
          return { ok: true, reachable: false, ...base, message: 'API key 未配置：请设置 apiKey / apiKeyEnv / 对应环境变量（见 README 解析优先级）' }
        }
        // 轻量探测：GET {baseUrl}/models（带有效 key）——只验证端点可达 +
        // 鉴权有效，不发送图片、不消耗推理额度。
        const probe = await probeVisionEndpoint(baseUrl, apiKey, TEST_TIMEOUT_MS)
        if (probe.ok) {
          return {
            ok: true,
            reachable: true,
            statusCode: probe.statusCode,
            latencyMs: probe.latencyMs,
            ...base,
            message: `端点可达（HTTP ${probe.statusCode}，${probe.latencyMs}ms）`,
          }
        }
        return {
          ok: true,
          reachable: false,
          statusCode: probe.statusCode,
          latencyMs: probe.latencyMs,
          ...base,
          message: probe.error ?? '探测失败',
        }
      } catch (error) {
        return { ok: false, reachable: false, ...base, message: error instanceof Error ? error.message : String(error) }
      }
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
        let providerInfo: {
          requested: string
          persisted: string
          kind: 'native' | 'configured' | 'unknown'
          providerId?: string
        } | null = null
        if (requestedProvider !== null) {
          const configured = readConfiguredProviders()
          const match = configured.find(entry => entry.id === requestedProvider)
          const kind = match !== undefined ? 'configured' : 'unknown'
          if (match !== undefined && !('apiKeyEnv' in partial) && match.apiKeyEnv !== undefined) {
            partial.apiKeyEnv = match.apiKeyEnv
          }
          providerInfo = { requested: requestedProvider, persisted: 'custom', kind }
        }
        // pi-ai 引用模式：providerId 必填；baseUrl 不落盘（运行时按
        // settings.yaml 路由 baseURL 覆盖 > catalog 协议段端点解析）；
        // apiKeyEnv 缺省继承路由的凭据引用。
        if (partial.provider === 'pi-ai') {
          const providerId = typeof partial.providerId === 'string' ? partial.providerId.trim() : ''
          if (providerId === '') {
            json(400, { ok: false, message: 'provider=pi-ai 时必须提供 providerId（settings.yaml 中 llm-pi-ai.providers 的路由 id）' })
            return
          }
          partial.providerId = providerId
          const configured = readConfiguredProviders()
          const match = configured.find(entry => entry.id === providerId)
          if (match !== undefined && !('apiKeyEnv' in partial) && match.apiKeyEnv !== undefined) {
            partial.apiKeyEnv = match.apiKeyEnv
          }
          delete partial.baseUrl
          providerInfo = {
            requested: 'pi-ai',
            persisted: 'pi-ai',
            kind: match !== undefined ? 'configured' : 'unknown',
            providerId,
          }
        }
        const result = api.writeConfig(partial)
        const providerNote = providerInfo === null
          ? null
          : providerInfo.persisted === 'pi-ai'
            ? providerInfo.kind === 'configured'
              ? `pi-ai 引用模式：供应商 ${providerInfo.providerId} 的端点/凭据按 settings.yaml + pi-ai catalog 运行时解析（baseUrl 不落盘）`
              : `未知供应商 ${providerInfo.providerId}：settings.yaml 无此路由，识图调用会报错——请先配置该供应商`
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
      // POST /test — lightweight reachability probe against the current
      // config: GET {effective baseUrl}/models with a valid key (no images,
      // no inference; pi-ai includes runtime resolution + modality check)
      if (method === 'POST' && (path === '/api/deepeye-vision/test' || path === '/api/deepeye-vision/test/')) {
        json(200, await api.testVision())
        return
      }
      json(404, { ok: false, message: 'not found' })
    } catch (error) {
      json(500, { ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }
}

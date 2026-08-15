/**
 * DeepEye plugin configuration schema.
 *
 * Cordis-native config: declared via schemastery, fed from cordis.yml or
 * environment variables. The user provides exactly one vision backend.
 *
 * API Key resolution priority:
 *   1. Explicit `apiKey` in cordis.yml config
 *   2. `apiKeyEnv`-named environment variable
 *   3. Same-named credential in `$DSH_HOME/.credentials.yaml`
 *      (single-line YAML: `NAME: value`, matching the DSH credential service
 *      convention; the env-var name doubles as the credential reference)
 *   4. Provider-specific env var (auto-detected from `provider`)
 *   5. Generic `DEEPEYE_API_KEY` env var
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'

/** Vision backend selector. */
export type DeepeyeProvider = 'openai' | 'gemini' | 'custom' | 'pi-ai'

/** DeepEye plugin configuration. */
export interface Config {
  /** Vision backend. */
  provider: DeepeyeProvider
  /**
   * pi-ai 引用模式（provider='pi-ai'）：llm-pi-ai.providers 的路由 id
   * （如 opencode-go）。baseUrl/apiKey 不落快照，每次调用按 settings.yaml +
   * pi-ai catalog + DSH 凭据运行时解析。
   */
  providerId: string
  /**
   * API key for the selected provider. If empty, falls back to env vars:
   * openai → OPENAI_API_KEY, gemini → GEMINI_API_KEY, custom → DEEPEYE_API_KEY.
   * pi-ai mode ignores this fallback — the key comes from the referenced
   * route's apiKeyEnv (see src/pi-ai.ts).
   */
  apiKey: string
  /**
   * Optional env var name to read the API key from (e.g. OPENCODE_GO_API_KEY).
   * Checked after `apiKey`, before provider-specific env vars. When the env
   * var is unset, the same name is looked up in `$DSH_HOME/.credentials.yaml`
   * (single-line YAML `NAME: value`), so the key can live in the DSH
   * credentials file with no environment variable set.
   */
  apiKeyEnv: string
  /** Base URL override (for custom or self-hosted endpoints). */
  baseUrl: string
  /** Default vision model name. Empty = provider default. */
  model: string
  /** Enable result caching to reduce API calls. */
  cacheEnabled: boolean
  /** Max cache entries before eviction. */
  cacheMaxSize: number
  /** Cache entry lifetime in seconds (0 disables TTL). */
  cacheTtlSeconds: number
  /** Max image dimension (px). Larger images are resized before sending. */
  maxImageDimension: number
  /** JPEG quality for preprocessing (1-100). */
  jpegQuality: number
  /** Maximum tokens returned by OpenAI-compatible vision endpoints. */
  maxTokens: number
  /** Timeout in milliseconds for outgoing HTTP requests. */
  requestTimeout: number
  /** Number of retries for transient HTTP failures (429/5xx/network errors). */
  maxRetries: number
  /** Base delay in milliseconds before the first retry (exponential backoff). */
  retryDelay: number
  /** Maximum bytes accepted when downloading an image from an HTTP(S) URL. */
  maxImageDownloadBytes: number
  /**
   * Paste-compat mode: how pasted image attachments are handled before they
   * reach the LLM. DSH stores pasted images as durable attachments and puts an
   * `image` content block in the user message; text-only adapters (DeepSeek)
   * reject that block with UNSUPPORTED_CONTENT. When enabled, the plugin
   * vision-translates the image into text and replays the rewritten request.
   * `off` disables the hook entirely; `auto` translates only when the target
   * model declares no image input modality; `force` always translates.
   */
  pasteCompat: 'off' | 'auto' | 'force'
}

/** Runtime configuration schema for the DeepEye vision plugin. */
export const Config: z<Config> = z.object({
  provider: z.union(['openai', 'gemini', 'custom', 'pi-ai'] as const).default('openai')
    .description('Vision backend: openai, gemini, pi-ai (reference a configured llm-pi-ai provider route), or any OpenAI-compatible endpoint (custom)'),
  providerId: z.string().default('')
    .description('pi-ai reference mode: llm-pi-ai.providers route id (e.g. opencode-go); baseUrl/apiKey resolved at call time from settings.yaml + pi-ai catalog + credentials'),
  apiKey: z.string().default('')
    .description('API key; empty falls back to OPENAI_API_KEY / GEMINI_API_KEY / DEEPEYE_API_KEY by provider'),
  apiKeyEnv: z.string().default('')
    .description('Optional env var name to read the API key from (e.g. OPENCODE_GO_API_KEY); checked after apiKey, before provider-specific env vars'),
  baseUrl: z.string().default('')
    .description('Base URL override for custom or self-hosted endpoints'),
  model: z.string().default('')
    .description('Vision model name; empty uses the provider default'),
  cacheEnabled: z.boolean().default(true),
  requestTimeout: z.number().default(30000)
    .description('Timeout in milliseconds for outgoing HTTP requests'),
  maxRetries: z.number().default(2)
    .description('Number of retries for transient HTTP failures (429/5xx/network errors)'),
  retryDelay: z.number().default(1000)
    .description('Base delay in milliseconds before the first retry (exponential backoff)'),
  maxImageDownloadBytes: z.number().default(20 * 1024 * 1024)
    .description('Maximum bytes accepted when downloading an image from an HTTP(S) URL'),
  cacheMaxSize: z.number().default(200),
  cacheTtlSeconds: z.number().default(24 * 60 * 60)
    .description('Cache entry lifetime in seconds (0 disables TTL)'),
  maxImageDimension: z.number().default(1536),
  jpegQuality: z.number().default(85),
  maxTokens: z.number().default(4096)
    .description('Maximum response tokens for OpenAI-compatible vision endpoints'),
  pasteCompat: z.union(['off', 'auto', 'force'] as const).default('auto')
    .description('Paste-compat mode: pasted images are vision-translated into text before text-only adapters. off=disabled, auto=only when the target model lacks image input, force=always translate'),
})

/** DSH home directory (env `DSH_HOME`, falling back to `~/.dsh`). */
export function resolveDshHome(): string {
  const env = process.env.DSH_HOME
  return env !== undefined && env.trim() !== ''
    ? env
    : join(process.env.HOME ?? '', '.dsh')
}

/**
 * Look up a credential by name in `$DSH_HOME/.credentials.yaml`.
 *
 * The file uses one `NAME: value` pair per line (DSH credential service
 * convention). The name is matched with regex-escaping so credential names
 * containing regex metacharacters still resolve; surrounding quotes on the
 * value are stripped.
 *
 * @param name - Credential name (also used as the env-var name in apiKeyEnv).
 * @returns The credential value, or null when missing/unreadable.
 */
export function readCredential(name: string): string | null {
  try {
    const text = readFileSync(join(resolveDshHome(), '.credentials.yaml'), 'utf8')
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = text.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*:\\s*(\\S+)`))
    if (match === null) return null
    return match[1]!.replace(/^["']|["']$/g, '')
  } catch {
    return null
  }
}

/** Where the effective API key comes from (for UI display; never the key). */
export type ApiKeySource = 'apiKey' | 'apiKeyEnv' | 'credentials' | 'env' | 'none'

const PROVIDER_ENV: Record<DeepeyeProvider, string> = {
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  custom: 'DEEPEYE_API_KEY',
  // pi-ai 模式的正式凭据链走 settings.yaml 路由 apiKeyEnv → env → 凭据
  // （见 src/pi-ai.ts）；此处仅保留通用兜底，避免解析链崩溃。
  'pi-ai': 'DEEPEYE_API_KEY',
}

/**
 * Resolve the effective API key from config + env vars.
 * Priority: config.apiKey > apiKeyEnv env var > apiKeyEnv credential in
 * `$DSH_HOME/.credentials.yaml` > provider-specific env > DEEPEYE_API_KEY.
 */
export function resolveApiKey(config: { apiKey?: string; apiKeyEnv?: string; provider?: string }): string {
  if (config.apiKey) return config.apiKey
  if (config.apiKeyEnv) {
    const direct = process.env[config.apiKeyEnv]
    if (direct) return direct
    const credential = readCredential(config.apiKeyEnv)
    if (credential !== null) return credential
  }
  const provider = (config.provider ?? 'openai') as DeepeyeProvider
  return process.env[PROVIDER_ENV[provider]] || process.env.DEEPEYE_API_KEY || ''
}

/**
 * Report where the effective API key comes from, without exposing the key.
 * Useful for settings UI: shows the resolution result while keeping the
 * credential itself server-side.
 */
export function resolveApiKeySource(config: Pick<Config, 'apiKey' | 'apiKeyEnv' | 'provider'>): ApiKeySource {
  if (config.apiKey) return 'apiKey'
  if (config.apiKeyEnv) {
    if (process.env[config.apiKeyEnv]) return 'apiKeyEnv'
    if (readCredential(config.apiKeyEnv) !== null) return 'credentials'
  }
  if (process.env[PROVIDER_ENV[config.provider]] || process.env.DEEPEYE_API_KEY) return 'env'
  return 'none'
}

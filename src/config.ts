/**
 * DeepEye plugin configuration schema.
 *
 * Cordis-native config: declared via schemastery, fed from cordis.yml or
 * environment variables. The user provides exactly one vision backend.
 *
 * API Key resolution priority:
 *   1. Explicit `apiKey` in cordis.yml config
 *   2. Provider-specific env var (auto-detected from `provider`)
 *   3. Generic `DEEPEYE_API_KEY` env var
 */
import z from '@deepseek-ai/schemastery'

/** Vision backend selector. */
export type DeepeyeProvider = 'openai' | 'gemini' | 'custom'

/** DeepEye plugin configuration. */
export interface Config {
  /** Vision backend. */
  provider: DeepeyeProvider
  /**
   * API key for the selected provider. If empty, falls back to env vars:
   * openai → OPENAI_API_KEY, gemini → GEMINI_API_KEY, custom → DEEPEYE_API_KEY.
   */
  apiKey: string
  /** Base URL override (for custom or self-hosted endpoints). */
  baseUrl: string
  /** Default vision model name. Empty = provider default. */
  model: string
  /** Enable result caching to reduce API calls. */
  cacheEnabled: boolean
  /** Max cache entries before eviction. */
  cacheMaxSize: number
  /** Max image dimension (px). Larger images are resized before sending. */
  maxImageDimension: number
  /** JPEG quality for preprocessing (1-100). */
  jpegQuality: number
  /** Maximum tokens returned by OpenAI-compatible vision endpoints. */
  maxTokens: number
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
  provider: z.union(['openai', 'gemini', 'custom'] as const).default('openai')
    .description('Vision backend: openai, gemini, or any OpenAI-compatible endpoint (custom)'),
  apiKey: z.string().default('')
    .description('API key; empty falls back to OPENAI_API_KEY / GEMINI_API_KEY / DEEPEYE_API_KEY by provider'),
  baseUrl: z.string().default('')
    .description('Base URL override for custom or self-hosted endpoints'),
  model: z.string().default('')
    .description('Vision model name; empty uses the provider default'),
  cacheEnabled: z.boolean().default(true),
  cacheMaxSize: z.number().default(200),
  maxImageDimension: z.number().default(1536),
  jpegQuality: z.number().default(85),
  maxTokens: z.number().default(4096)
    .description('Maximum response tokens for OpenAI-compatible vision endpoints'),
  pasteCompat: z.union(['off', 'auto', 'force'] as const).default('auto')
    .description('Paste-compat mode: pasted images are vision-translated into text before text-only adapters. off=disabled, auto=only when the target model lacks image input, force=always translate'),
})

/**
 * Resolve the effective API key from config + env vars.
 * Priority: config.apiKey > provider-specific env > DEEPEYE_API_KEY
 */
export function resolveApiKey(config: Config): string {
  if (config.apiKey) return config.apiKey

  const envMap: Record<string, string> = {
    openai: process.env.OPENAI_API_KEY || '',
    gemini: process.env.GEMINI_API_KEY || '',
    custom: process.env.DEEPEYE_API_KEY || '',
  }

  return envMap[config.provider] || process.env.DEEPEYE_API_KEY || ''
}

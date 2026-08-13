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
import { z } from '@deepseek-ai/schemastery'

export const Config = z.object({
  /** Vision backend: 'openai' | 'gemini' | 'custom' */
  provider: z.enum(['openai', 'gemini', 'custom']).default('openai'),

  /**
   * API key for the selected provider.
   * If empty, falls back to env vars based on provider:
   * - openai  → OPENAI_API_KEY
   * - gemini  → GEMINI_API_KEY
   * - custom  → DEEPEYE_API_KEY
   */
  apiKey: z.string().default(''),

  /** Base URL override (for custom or self-hosted endpoints). */
  baseUrl: z.string().default(''),

  /** Default vision model name. Empty = provider default. */
  model: z.string().default(''),

  /** Enable result caching to reduce API calls. */
  cacheEnabled: z.boolean().default(true),

  /** Max cache entries before eviction. */
  cacheMaxSize: z.number().default(200),

  /** Max image dimension (px). Larger images are resized before sending. */
  maxImageDimension: z.number().default(1536),

  /** JPEG quality for preprocessing (1-100). */
  jpegQuality: z.number().default(85),
})

export type Config = z.infer<typeof Config>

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

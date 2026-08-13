/**
 * DeepEye plugin configuration schema.
 *
 * Cordis-native config: declared via schemastery, fed from cordis.yml or
 * environment variables. The user provides exactly one vision backend.
 */
import { z } from '@deepseek-ai/schemastery'

export const Config = z.object({
  /** Vision backend: 'openai' | 'gemini' | 'custom' */
  provider: z.enum(['openai', 'gemini', 'custom']).default('openai'),

  /** API key for the selected provider. Falls back to env vars. */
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

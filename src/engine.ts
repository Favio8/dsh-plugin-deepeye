/**
 * DeepEye vision execution engine.
 *
 * Encapsulates the full pipeline: parse source → preprocess → cache check
 * → call adapter → cache write. Shared by all vision tools.
 */
import type { Config } from './config.ts'
import { resolveApiKey } from './config.ts'
import { resolvePiAiEndpoint } from './pi-ai.ts'
import { VisionCache } from './cache.ts'
import { parseImageSource, preprocessImage } from './image-utils.ts'
import { createVisionAdapter } from './vision/factory.ts'
import { isVisionError, VisionError, messageOf } from './errors.ts'

export class VisionEngine {
  private readonly cache: VisionCache
  private readonly config: Config
  private readonly apiKey: string

  constructor(config: Config) {
    this.config = config
    this.apiKey = resolveApiKey(config)
    this.cache = new VisionCache(config.cacheMaxSize, config.cacheTtlSeconds)
  }

  /**
   * Whether this backend can be used with the current config.
   * OpenAI-compatible local endpoints may be keyless, so only Gemini strictly
   * requires a key; the adapters themselves still surface auth errors when the
   * selected service rejects a missing/invalid key.
   */
  isConfigured(): boolean {
    if (this.config.provider === 'gemini') return this.apiKey.length > 0
    // OpenAI without a key is only usable through a custom/proxy base URL
    // (e.g. Ollama/vLLM); the official endpoint will reject it anyway.
    if (this.config.provider === 'openai') {
      return this.apiKey.length > 0 || this.config.baseUrl.length > 0
    }
    // Custom OpenAI-compatible endpoints may be keyless.
    return true
  }

  /** Backend identity used in cache keys: provider|baseUrl. */
  private endpointIdentity(): string {
    return `${this.config.provider}|${this.config.baseUrl}`
  }

  /**
   * Run the full vision pipeline on an image source.
   *
   * @param imageSource - Local path, URL, or data URI.
   * @param prompt - The prompt to send with the image.
   * @param modelOverride - Optional per-call model override.
   * @param signal - AbortSignal for cancellation.
   * @returns The vision model's text response.
   */
  async run(
    imageSource: string,
    prompt: string,
    modelOverride?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    // 1. Parse image source (classified VisionError on failure)
    const { base64Data, mimeType } = await parseImageSource(imageSource, {
      timeoutMs: this.config.requestTimeout,
      maxBytes: this.config.maxImageDownloadBytes,
      maxRetries: this.config.maxRetries,
      retryDelay: this.config.retryDelay,
      signal,
    })

    return this.runRaw(base64Data, mimeType, prompt, modelOverride, signal)
  }

  /**
   * Run the vision pipeline on raw base64 data.
   *
   * @param base64Data - Base64-encoded image data.
   * @param mimeType - MIME type of the image.
   * @param prompt - The prompt to send with the image.
   * @param modelOverride - Optional per-call model override.
   * @param signal - AbortSignal for cancellation.
   * @returns The vision model's text response.
   */
  async runRaw(
    base64Data: string,
    mimeType: string,
    prompt: string,
    modelOverride?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    // 2. Preprocess (resize + JPEG conversion)
    const [processedData, processedMime] = await preprocessImage(
      base64Data,
      mimeType,
      this.config.maxImageDimension,
      this.config.jpegQuality,
    )

    // 3. Cache lookup (key covers backend identity, image, prompt, model)
    const effectiveModel = modelOverride || this.config.model || ''
    // pi-ai 引用模式：端点/模态/凭据按模型从 catalog 解析，模型必填。
    if (this.config.provider === 'pi-ai' && effectiveModel === '') {
      throw new Error('pi-ai 引用模式需要显式视觉模型（config.model 或 model 覆盖）——端点与模态按模型从 catalog 解析')
    }
    const cacheKey = VisionCache.computeKey(
      this.endpointIdentity(),
      processedData,
      prompt,
      effectiveModel,
    )
    if (this.config.cacheEnabled) {
      const cached = this.cache.get(cacheKey)
      if (cached !== undefined) return cached
    }

    // 4. Call vision adapter
    let adapter
    if (this.config.provider === 'pi-ai') {
      // 每次调用解析（settings.yaml 路由 → catalog 协议段端点 → 凭据链），
      // 不缓存快照：settings.yaml / 凭据变更即时生效。
      const resolved = resolvePiAiEndpoint({
        providerId: this.config.providerId,
        model: effectiveModel,
        apiKeyEnv: this.config.apiKeyEnv,
      })
      adapter = createVisionAdapter(this.config, '', modelOverride, resolved)
    } else {
      adapter = createVisionAdapter(this.config, this.apiKey, modelOverride)
    }
    let result: string
    try {
      result = await adapter.describe(processedData, processedMime, prompt, signal)
    } catch (error) {
      if (signal?.aborted) throw error
      if (isVisionError(error)) throw error
      // Unexpected non-classified failure: keep it actionable but never crash.
      throw new VisionError('internal', `视觉分析失败：${messageOf(error)}`, {
        cause: error,
        context: `${this.config.provider}/${effectiveModel || '(default)'}`,
      })
    }

    // 5. Write to cache
    if (this.config.cacheEnabled) {
      this.cache.set(cacheKey, result)
    }

    return result
  }
}

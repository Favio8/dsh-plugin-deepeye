/**
 * DeepEye vision execution engine.
 *
 * Encapsulates the full pipeline: parse source → preprocess → cache check
 * → call adapter → cache write. Shared by all five vision tools.
 */
import type { Config } from './config.ts'
import { resolveApiKey } from './config.ts'
import { VisionCache } from './cache.ts'
import { parseImageSource, preprocessImage } from './image-utils.ts'
import { createVisionAdapter } from './vision/factory.ts'

export class VisionEngine {
  private readonly cache: VisionCache
  private readonly config: Config
  private readonly apiKey: string

  constructor(config: Config) {
    this.config = config
    this.apiKey = resolveApiKey(config)
    this.cache = new VisionCache(config.cacheMaxSize)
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
    // 1. Parse image source
    const { base64Data, mimeType } = await parseImageSource(imageSource)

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

    // 3. Check cache
    const effectiveModel = modelOverride || this.config.model || ''
    if (this.config.cacheEnabled) {
      const cacheKey = VisionCache.computeKey(processedData, prompt, effectiveModel)
      const cached = this.cache.get(cacheKey)
      if (cached !== undefined) return cached
    }

    // 4. Call vision adapter
    const adapter = createVisionAdapter(this.config, this.apiKey, modelOverride)
    const result = await adapter.describe(processedData, processedMime, prompt, signal)

    // 5. Write to cache
    if (this.config.cacheEnabled) {
      const cacheKey = VisionCache.computeKey(processedData, prompt, effectiveModel)
      this.cache.set(cacheKey, result)
    }

    return result
  }
}

/**
 * Vision adapter factory.
 *
 * Creates the appropriate adapter instance based on the plugin config.
 */
import type { Config } from '../config.ts'
import type { VisionAdapter } from './base.ts'
import { OpenAIAdapter } from './openai.ts'
import { GeminiAdapter } from './gemini.ts'

/**
 * Create a vision adapter from the resolved plugin config.
 *
 * @param config - The resolved plugin configuration.
 * @param apiKey - The resolved API key (already checked env fallback).
 * @param modelOverride - Optional per-call model override.
 * @returns A VisionAdapter instance.
 */
export function createVisionAdapter(
  config: Config,
  apiKey: string,
  modelOverride?: string,
): VisionAdapter {
  const effectiveModel = modelOverride || config.model || undefined

  switch (config.provider) {
    case 'openai':
      return new OpenAIAdapter({
        apiKey,
        baseUrl: config.baseUrl || undefined,
        model: effectiveModel,
        maxTokens: config.maxTokens,
        timeoutMs: config.requestTimeout,
        maxRetries: config.maxRetries,
        retryDelay: config.retryDelay,
      })

    case 'gemini':
      return new GeminiAdapter({
        apiKey,
        baseUrl: config.baseUrl || undefined,
        model: effectiveModel,
        maxTokens: config.maxTokens,
        timeoutMs: config.requestTimeout,
        maxRetries: config.maxRetries,
        retryDelay: config.retryDelay,
      })

    case 'custom':
      // Custom uses OpenAI-compatible endpoint with user-supplied baseUrl
      return new OpenAIAdapter({
        apiKey,
        baseUrl: config.baseUrl,
        model: effectiveModel,
        maxTokens: config.maxTokens,
        timeoutMs: config.requestTimeout,
        maxRetries: config.maxRetries,
        retryDelay: config.retryDelay,
      })

    default:
      throw new Error(`Unsupported vision provider: ${config.provider}`)
  }
}

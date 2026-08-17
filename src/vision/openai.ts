/**
 * OpenAI-compatible vision adapter.
 *
 * Works with OpenAI GPT-4o, GPT-4-vision, and any OpenAI-compatible
 * API endpoint (e.g. vLLM, LM Studio, Azure OpenAI, Zhipu GLM-4V).
 */
import type { VisionAdapter } from './base.ts'
import { fetchWithRetry } from '../http.ts'
import {
  VisionError,
  friendlyHttpError,
  friendlyFetchError,
  friendlyEmptyError,
  messageOf,
} from '../errors.ts'

interface OpenAIAdapterOptions {
  apiKey: string
  baseUrl?: string
  model?: string
  maxTokens?: number
  timeoutMs?: number
  maxRetries?: number
  retryDelay?: number
}

const DEFAULT_MODEL = 'gpt-4o'
const DEFAULT_BASE_URL = 'https://api.openai.com/v1'

/**
 * OpenAI reasoning models (o-series / gpt-5) require `max_completion_tokens`;
 * chat models use the legacy `max_tokens`.
 */
function maxTokensField(model: string): 'max_completion_tokens' | 'max_tokens' {
  return /^(o\d|o\d-mini|gpt-5)/i.test(model.trim())
    ? 'max_completion_tokens'
    : 'max_tokens'
}

export class OpenAIAdapter implements VisionAdapter {
  readonly provider = 'openai'
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly model: string
  private readonly maxTokens: number
  private readonly timeoutMs: number
  private readonly maxRetries: number
  private readonly retryDelay: number

  constructor(options: OpenAIAdapterOptions) {
    this.apiKey = options.apiKey
    this.baseUrl = options.baseUrl || DEFAULT_BASE_URL
    this.model = options.model || DEFAULT_MODEL
    this.maxTokens = options.maxTokens || 4096
    this.timeoutMs = options.timeoutMs ?? 30000
    this.maxRetries = options.maxRetries ?? 2
    this.retryDelay = options.retryDelay ?? 1000
  }

  async describe(
    base64Data: string,
    mimeType: string,
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const context = `${this.provider}/${this.model}`

    let response: Response
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      // OpenAI-compatible local endpoints (Ollama/vLLM) often do not require a key.
      if (this.apiKey) {
        headers.Authorization = `Bearer ${this.apiKey}`
      }
      response = await fetchWithRetry(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.model,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:${mimeType};base64,${base64Data}`,
                  },
                },
              ],
            },
          ],
          [maxTokensField(this.model)]: this.maxTokens,
        }),
      }, {
        timeoutMs: this.timeoutMs,
        maxRetries: this.maxRetries,
        retryDelay: this.retryDelay,
        signal,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof VisionError) throw error
      throw friendlyFetchError(error, {
        timeoutMs: this.timeoutMs,
        context,
      })
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw friendlyHttpError(response.status, errText, context)
    }

    let data: { choices?: Array<{ message?: { content?: string } }> }
    try {
      data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>
      }
    } catch (error) {
      throw new VisionError(
        'api',
        `视觉 API 返回了无法解析的响应体（${context}）：${messageOf(error)}`,
        { context, cause: error },
      )
    }

    const content = data.choices?.[0]?.message?.content?.trim()
    if (!content) throw friendlyEmptyError(context)
    return content
  }
}

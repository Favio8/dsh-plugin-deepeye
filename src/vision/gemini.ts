/**
 * Google Gemini vision adapter.
 *
 * Uses the Gemini generateContent API with inline image data.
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

interface GeminiAdapterOptions {
  apiKey: string
  baseUrl?: string
  model?: string
  maxTokens?: number
  timeoutMs?: number
  maxRetries?: number
  retryDelay?: number
}

const DEFAULT_MODEL = 'gemini-2.0-flash'
const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

export class GeminiAdapter implements VisionAdapter {
  readonly provider = 'gemini'
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly model: string
  private readonly maxTokens: number
  private readonly timeoutMs: number
  private readonly maxRetries: number
  private readonly retryDelay: number

  constructor(options: GeminiAdapterOptions) {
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
    if (!this.apiKey) {
      throw new VisionError(
        'auth',
        '未配置视觉 API Key（Gemini）。请在配置中设置 apiKey，或设置环境变量 GEMINI_API_KEY。',
        { context },
      )
    }

    const url = `${this.baseUrl}/models/${this.model}:generateContent`

    let response: Response
    try {
      response = await fetchWithRetry(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                {
                  inline_data: {
                    mime_type: mimeType,
                    data: base64Data,
                  },
                },
              ],
            },
          ],
          generationConfig: { maxOutputTokens: this.maxTokens },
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

    let data: {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
      error?: { message?: string }
    }
    try {
      data = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
        error?: { message?: string }
      }
    } catch (error) {
      throw new VisionError(
        'api',
        `视觉 API 返回了无法解析的响应体（${context}）：${messageOf(error)}`,
        { context, cause: error },
      )
    }

    const parts = data.candidates?.[0]?.content?.parts ?? []
    const text = parts
      .map((p) => p.text ?? '')
      .filter(Boolean)
      .join('\n')
      .trim()
    if (!text) throw friendlyEmptyError(context)
    return text
  }
}

/**
 * OpenAI-compatible vision adapter.
 *
 * Works with OpenAI GPT-4o, GPT-4-vision, and any OpenAI-compatible
 * API endpoint (e.g. vLLM, LM Studio, Azure OpenAI).
 */
import type { VisionAdapter } from './base.ts'

interface OpenAIAdapterOptions {
  apiKey: string
  baseUrl?: string
  model?: string
  maxTokens?: number
}

const DEFAULT_MODEL = 'gpt-4o'
const DEFAULT_BASE_URL = 'https://api.openai.com/v1'

export class OpenAIAdapter implements VisionAdapter {
  readonly provider = 'openai'
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly model: string
  private readonly maxTokens: number

  constructor(options: OpenAIAdapterOptions) {
    this.apiKey = options.apiKey
    this.baseUrl = options.baseUrl || DEFAULT_BASE_URL
    this.model = options.model || DEFAULT_MODEL
    this.maxTokens = options.maxTokens || 4096
  }

  async describe(
    base64Data: string,
    mimeType: string,
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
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
        max_tokens: this.maxTokens,
      }),
      signal,
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(
        `OpenAI API error ${response.status}: ${errText.slice(0, 200)}`,
      )
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    return data.choices?.[0]?.message?.content ?? ''
  }
}

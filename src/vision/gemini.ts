/**
 * Google Gemini vision adapter.
 *
 * Uses the Gemini generateContent API with inline image data.
 */
import type { VisionAdapter } from './base.ts'

interface GeminiAdapterOptions {
  apiKey: string
  baseUrl?: string
  model?: string
}

const DEFAULT_MODEL = 'gemini-2.0-flash'
const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

export class GeminiAdapter implements VisionAdapter {
  readonly provider = 'gemini'
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly model: string

  constructor(options: GeminiAdapterOptions) {
    this.apiKey = options.apiKey || process.env.GEMINI_API_KEY || ''
    this.baseUrl = options.baseUrl || DEFAULT_BASE_URL
    this.model = options.model || DEFAULT_MODEL
  }

  async describe(
    base64Data: string,
    mimeType: string,
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const url = `${this.baseUrl}/models/${this.model}:generateContent?key=${this.apiKey}`

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
      }),
      signal,
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(
        `Gemini API error ${response.status}: ${errText.slice(0, 200)}`,
      )
    }

    const data = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> }
      }>
    }
    const parts = data.candidates?.[0]?.content?.parts ?? []
    return parts
      .map((p) => p.text ?? '')
      .filter(Boolean)
      .join('\n')
  }
}

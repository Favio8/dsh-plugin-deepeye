/**
 * Vision adapter abstract interface.
 *
 * Each backend (OpenAI, Gemini, custom) implements this interface
 * to translate image + prompt into a text response.
 */

export interface VisionAdapter {
  /** Provider identifier, e.g. 'openai', 'gemini', 'custom'. */
  readonly provider: string

  /**
   * Send an image + prompt to the vision model and return the text response.
   *
   * @param base64Data - Base64-encoded image data (no data URI prefix).
   * @param mimeType - MIME type of the image (e.g. 'image/jpeg').
   * @param prompt - The text prompt to send alongside the image.
   * @param signal - AbortSignal for cancellation support.
   * @returns The model's text response.
   */
  describe(
    base64Data: string,
    mimeType: string,
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string>
}

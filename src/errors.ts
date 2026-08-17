/**
 * DeepEye error taxonomy.
 *
 * Every failure surfaced to the model is classified into a small set of
 * machine-checkable codes and rendered as a *user-actionable Chinese message*:
 * the LLM can tell the user exactly what to fix instead of echoing a raw
 * provider JSON blob (the pre-fix behavior for 401/429/…).
 */

/** Classified error kinds. */
export type VisionErrorCode =
  | 'auth'        // 401/403: invalid/expired/forbidden key
  | 'rate_limit'  // 429: throttled, retries exhausted
  | 'timeout'     // request exceeded per-attempt timeout
  | 'empty'       // provider returned no text content
  | 'network'     // fetch-level failure (ECONNREFUSED, DNS, aborted…)
  | 'api'         // other provider HTTP errors
  | 'image'       // image source problems (missing file, download fail, bad data URI…)
  | 'layout'      // layout analysis could not produce valid JSON
  | 'internal'    // anything else

/** Classified vision error with a friendly, actionable message. */
export class VisionError extends Error {
  readonly code: VisionErrorCode
  /** HTTP status when the error originated from an HTTP response. */
  readonly status?: number
  /** Provider/model context, e.g. 'custom/glm-4v-flash'. */
  readonly context?: string

  constructor(
    code: VisionErrorCode,
    message: string,
    options: { status?: number; context?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'VisionError'
    this.code = code
    this.status = options.status
    this.context = options.context
  }
}

/** Whether a thrown value is a classified VisionError. */
export function isVisionError(error: unknown): error is VisionError {
  return error instanceof VisionError
}

/** Extract a human-readable reason from a raw thrown value. */
export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

/** Trim a provider error body to a short, useful snippet. */
function trimErrorBody(body: string, max = 160): string {
  const text = body.trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * Build a friendly, user-actionable message for an HTTP failure from an
 * OpenAI-compatible or Gemini vision endpoint.
 */
export function friendlyHttpError(
  status: number,
  body: string,
  context: string,
): VisionError {
  const detail = trimErrorBody(body)
  if (status === 401 || status === 403) {
    return new VisionError(
      'auth',
      `视觉 API 鉴权失败（HTTP ${status}）：API Key 无效、已过期或无权访问该模型（${context}）。` +
        (detail ? ` 服务端返回：${detail}` : '') +
        '\n请检查 DEEPEYE_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY 环境变量或配置文件中的 apiKey，并确认该账号可访问当前模型。',
      { status, context },
    )
  }
  if (status === 429) {
    return new VisionError(
      'rate_limit',
      `视觉 API 限流（HTTP 429）：请求过于频繁，自动重试后仍被限制（模型：${context}）。` +
        '\n请稍等片刻再试，或换用其他模型（如 glm-4v-flash），或调大 config.retryDelay / maxRetries。' +
        (detail ? ` 服务端返回：${detail}` : ''),
      { status, context },
    )
  }
  if (status >= 500) {
    return new VisionError(
      'api',
      `视觉 API 服务端错误（HTTP ${status}，模型：${context}）。` +
        (detail ? ` 服务端返回：${detail}` : '') +
        '\n可稍后重试；若持续出现请检查模型服务状态。',
      { status, context },
    )
  }
  return new VisionError(
    'api',
    `视觉 API 请求失败（HTTP ${status}，模型：${context}）。` +
      (detail ? ` 服务端返回：${detail}` : '') +
      '\n请检查 baseUrl、模型名与请求参数是否正确。',
    { status, context },
  )
}

/** Map a raw fetch-level failure (timeout/network/abort) into a VisionError. */
export function friendlyFetchError(
  error: unknown,
  ctx: { timeoutMs?: number; context?: string },
): VisionError {
  const reason = messageOf(error)
  const lower = reason.toLowerCase()
  if (lower.includes('timed out') || lower.includes('timeout') || lower.includes('aborted')) {
    return new VisionError(
      'timeout',
      `视觉 API 请求超时（${ctx.timeoutMs ?? '未知'}ms，模型：${ctx.context ?? '未知'}）。` +
        '\n可调大 config.requestTimeout 后重试，或稍后再试。',
      { context: ctx.context, cause: error },
    )
  }
  return new VisionError(
    'network',
    `无法连接视觉 API（模型：${ctx.context ?? '未知'}）：${reason}` +
      '\n请检查网络与 baseUrl 配置。',
    { context: ctx.context, cause: error },
  )
}

/** Friendly error for an invalid/empty vision result. */
export function friendlyEmptyError(context: string): VisionError {
  return new VisionError(
    'empty',
    `视觉模型未返回任何文字内容（模型：${context}）。` +
      '\n可换模型（如 glm-4v-flash）重试，或检查图片是否有效。',
    { context },
  )
}

/** Friendly error for an empty/unresolvable API key. */
export function friendlyNoKeyError(context: string): VisionError {
  return new VisionError(
    'auth',
    `未配置视觉 API Key（模型：${context}）。` +
      '\n请在配置中设置 apiKey，或设置环境变量 DEEPEYE_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY 后重启 dsh。',
    { context },
  )
}

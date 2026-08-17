/**
 * Shared HTTP helpers for DeepEye.
 *
 * Provides a small fetch wrapper with timeout and retry/backoff for transient
 * failures (429, 5xx, and network errors). Both vision adapters and the image
 * downloader use this so behavior stays consistent.
 */

export interface FetchRetryOptions {
  /** Per-attempt timeout in milliseconds. */
  timeoutMs?: number
  /** Number of retries after the initial attempt. */
  maxRetries?: number
  /** Base delay in milliseconds before the first retry. */
  retryDelay?: number
  /** External abort signal (e.g. from the caller/tool execution). */
  signal?: AbortSignal
}

const DEFAULT_TIMEOUT = 30_000
const DEFAULT_MAX_RETRIES = 2
const DEFAULT_RETRY_DELAY = 1000
/** Upper bound for a single retry sleep (protects against huge Retry-After). */
const MAX_RETRY_DELAY_MS = 30_000

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = () => {
      if (timer !== undefined) clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }

    if (signal) {
      if (signal.aborted) {
        reject(signal.reason ?? new Error('Aborted'))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    timer = setTimeout(() => {
      // Remove the abort listener on the normal path so a long-lived signal
      // does not accumulate listeners from every retry sleep.
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
  })
}

/** Compute a retry sleep with server Retry-After and local backoff, capped. */
function retryDelayMs(
  retryAfter: string | null,
  attempt: number,
  baseDelay: number,
): number {
  const serverDelay = Number(retryAfter)
  const delay = Number.isFinite(serverDelay) && serverDelay > 0
    ? serverDelay * 1000
    : baseDelay * 2 ** attempt
  return Math.min(delay, MAX_RETRY_DELAY_MS)
}

/**
 * Fetch with per-attempt timeout and retry on transient failures.
 *
 * Non-transient HTTP responses (4xx other than 429) are returned as-is so the
 * caller can surface a provider-specific error message.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: FetchRetryOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES
  const retryDelay = options.retryDelay ?? DEFAULT_RETRY_DELAY

  let lastError: unknown

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs)

    const onExternalAbort = () => controller.abort(options.signal?.reason ?? new Error('Aborted'))
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timeout)
        throw options.signal.reason ?? new Error('Aborted')
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
      })

      const retryable = response.status === 429 || response.status >= 500
      if (!retryable || attempt >= maxRetries) {
        return response
      }

      // Try to respect the server's Retry-After header; fall back to backoff.
      // Both paths are capped so a misbehaving API cannot stall requests for hours.
      // Cancel the response body before sleeping so retries do not hold sockets.
      await response.body?.cancel().catch(() => undefined)
      const delay = retryDelayMs(response.headers.get('retry-after'), attempt, retryDelay)
      await sleep(delay, options.signal)
    } catch (error) {
      lastError = error
      // Abort from our own timeout or the external signal is not retryable.
      if (controller.signal.aborted || options.signal?.aborted) {
        throw error
      }
      if (attempt >= maxRetries) {
        throw error
      }
      await sleep(retryDelayMs(null, attempt, retryDelay), options.signal)
    } finally {
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  throw lastError
}

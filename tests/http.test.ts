import { describe, expect, it, vi, afterEach } from 'vitest'
import { fetchWithRetry } from '../src/http.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** A fetch mock that returns a sequence of responses. */
function mockFetchSequence(responses: Array<() => Response>) {
  const fn = vi.fn()
  for (const make of responses) {
    fn.mockImplementationOnce(make)
  }
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('fetchWithRetry', () => {
  it('returns non-retryable 4xx responses as-is', async () => {
    mockFetchSequence([() => new Response('bad', { status: 400 })])
    const res = await fetchWithRetry('https://x', {}, { maxRetries: 2 })
    expect(res.status).toBe(400)
  })

  it('retries 429 and succeeds on the second attempt', async () => {
    let calls = 0
    const fn = vi.fn(async () => {
      calls++
      if (calls === 1) return new Response('slow down', { status: 429 })
      return new Response('ok', { status: 200 })
    })
    vi.stubGlobal('fetch', fn)
    vi.useFakeTimers()

    const promise = fetchWithRetry('https://x', {}, { maxRetries: 2, retryDelay: 10 })
    await vi.advanceTimersByTimeAsync(100)
    const res = await promise
    expect(res.status).toBe(200)
    expect(calls).toBe(2)
  })

  it('respects Retry-After seconds', async () => {
    let calls = 0
    const fn = vi.fn(async () => {
      calls++
      if (calls === 1) {
        return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } })
      }
      return new Response('ok', { status: 200 })
    })
    vi.stubGlobal('fetch', fn)
    vi.useFakeTimers()

    const promise = fetchWithRetry('https://x', {}, { maxRetries: 2, retryDelay: 10 })
    await vi.advanceTimersByTimeAsync(1100)
    const res = await promise
    expect(res.status).toBe(200)
    expect(calls).toBe(2)
  })

  it('caps an oversized Retry-After so a single retry cannot stall for hours', async () => {
    let calls = 0
    const fn = vi.fn(async () => {
      calls++
      if (calls === 1) {
        return new Response('slow down', {
          status: 429,
          headers: { 'retry-after': '3600' },
        })
      }
      return new Response('ok', { status: 200 })
    })
    vi.stubGlobal('fetch', fn)
    vi.useFakeTimers()

    const promise = fetchWithRetry('https://x', {}, { maxRetries: 2, retryDelay: 10 })
    // The internal cap is 30s; only advance just past it, not the full hour.
    await vi.advanceTimersByTimeAsync(31_000)
    const res = await promise
    expect(res.status).toBe(200)
    expect(calls).toBe(2)
  })

  it('gives up after maxRetries and returns the last retryable response', async () => {
    let calls = 0
    const fn = vi.fn(async () => {
      calls++
      return new Response('busy', { status: 503 })
    })
    vi.stubGlobal('fetch', fn)
    vi.useFakeTimers()

    const promise = fetchWithRetry('https://x', {}, { maxRetries: 2, retryDelay: 10 })
    await vi.advanceTimersByTimeAsync(1000)
    const res = await promise
    expect(res.status).toBe(503)
    expect(calls).toBe(3)
  })

  it('aborts with the external signal and does not retry', async () => {
    const fn = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fn)

    const controller = new AbortController()
    controller.abort(new Error('user cancelled'))
    await expect(
      fetchWithRetry('https://x', {}, { signal: controller.signal }),
    ).rejects.toThrow('user cancelled')
    expect(fn).not.toHaveBeenCalled()
  })

  it('propagates timeouts as errors', async () => {
    // Simulate a real fetch: it hangs until the per-attempt signal aborts.
    const fn = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal!.reason ?? new Error('Aborted'))
          }, { once: true })
        }),
    )
    vi.stubGlobal('fetch', fn)
    vi.useFakeTimers()

    const promise = fetchWithRetry('https://x', {}, { timeoutMs: 50, maxRetries: 0 })
    // Attach the rejection handler before advancing time so the timed-out
    // rejection is never observed as unhandled by Node.
    const assertion = expect(promise).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(60)
    await assertion
  })
})

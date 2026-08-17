/**
 * Simple LRU cache for vision results.
 *
 * Caches (provider + baseUrl + imageHash + prompt + model) → response text to
 * reduce redundant API calls for repeated queries on the same image. Entries
 * expire after a configurable TTL; switching providers or endpoints changes
 * the cache key, so stale results from another backend can never leak in.
 */
import { createHash } from 'node:crypto'

interface CacheEntry {
  value: string
  timestamp: number
  /** Absolute expiry (ms); 0 = never expires. */
  expiresAt: number
}

export class VisionCache {
  private readonly store = new Map<string, CacheEntry>()
  private readonly maxSize: number
  /** Entry lifetime in ms; 0 disables expiry. */
  private readonly ttlMs: number

  constructor(maxSize: number = 200, ttlSeconds: number = 24 * 60 * 60) {
    this.maxSize = maxSize
    this.ttlMs = Math.max(0, Math.floor(ttlSeconds * 1000))
  }

  /**
   * Generate a cache key from the backend identity, image data, prompt, and model.
   * `endpoint` should include the provider and base URL, e.g. `custom|https://…`.
   */
  static computeKey(
    endpoint: string,
    imageBase64: string,
    prompt: string,
    model: string,
  ): string {
    const hash = createHash('sha256')
    hash.update(endpoint)
    hash.update('|')
    hash.update(imageBase64)
    hash.update(`|${prompt}|${model}`)
    return hash.digest('hex')
  }

  /** Get a cached result. Returns undefined if not found or expired. */
  get(key: string): string | undefined {
    const entry = this.store.get(key)
    if (!entry) return undefined

    if (this.ttlMs > 0 && Date.now() >= entry.expiresAt) {
      this.store.delete(key)
      return undefined
    }

    // Move to end (most recently used)
    this.store.delete(key)
    this.store.set(key, entry)
    return entry.value
  }

  /** Store a result in the cache. Evicts oldest entries when full. */
  set(key: string, value: string): void {
    // A non-positive max size disables caching entirely.
    if (this.maxSize <= 0) return
    // Delete first to refresh position if key already exists
    this.store.delete(key)

    // Evict oldest entries if at capacity
    while (this.store.size >= this.maxSize) {
      const firstKey = this.store.keys().next().value
      if (firstKey !== undefined) {
        this.store.delete(firstKey)
      } else {
        break
      }
    }

    this.store.set(key, {
      value,
      timestamp: Date.now(),
      expiresAt: this.ttlMs > 0 ? Date.now() + this.ttlMs : 0,
    })
  }

  /** Clear all cached entries. */
  clear(): void {
    this.store.clear()
  }

  /** Number of cached entries. */
  get size(): number {
    return this.store.size
  }
}

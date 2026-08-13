/**
 * Simple LRU cache for vision results.
 *
 * Caches (imageHash + prompt + model) → response text to reduce
 * redundant API calls for repeated queries on the same image.
 */
import { createHash } from 'node:crypto'

interface CacheEntry {
  value: string
  timestamp: number
}

export class VisionCache {
  private readonly store = new Map<string, CacheEntry>()
  private readonly maxSize: number

  constructor(maxSize: number = 200) {
    this.maxSize = maxSize
  }

  /** Generate a cache key from image data, prompt, and model. */
  static computeKey(
    imageBase64: string,
    prompt: string,
    model: string,
  ): string {
    const hash = createHash('sha256')
    hash.update(imageBase64)
    hash.update(`|${prompt}|${model}`)
    return hash.digest('hex')
  }

  /** Get a cached result. Returns undefined if not found. */
  get(key: string): string | undefined {
    const entry = this.store.get(key)
    if (!entry) return undefined

    // Move to end (most recently used)
    this.store.delete(key)
    this.store.set(key, entry)
    return entry.value
  }

  /** Store a result in the cache. Evicts oldest entries when full. */
  set(key: string, value: string): void {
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

    this.store.set(key, { value, timestamp: Date.now() })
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

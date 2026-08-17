import { describe, expect, it } from 'vitest'
import { VisionCache } from '../src/cache.ts'

/** Deterministic fake payloads (large enough to be realistic but small in tests). */
const image = 'iVBORw0KGgoAAAANSUhEUg=='
const promptA = '描述这张图片'
const promptB = '提取文字'

describe('VisionCache', () => {
  it('computes stable keys and distinguishes inputs', () => {
    const a = VisionCache.computeKey('custom|https://x', image, promptA, 'glm-4v-flash')
    const b = VisionCache.computeKey('custom|https://x', image, promptA, 'glm-4v-flash')
    const c = VisionCache.computeKey('custom|https://x', image, promptB, 'glm-4v-flash')
    const d = VisionCache.computeKey('openai|', image, promptA, 'glm-4v-flash')
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).not.toBe(d)
  })

  it('returns cached values and refreshes LRU order', () => {
    const cache = new VisionCache(3)
    const k1 = VisionCache.computeKey('p|b', image, promptA, 'm')
    const k2 = VisionCache.computeKey('p|b', image, promptB, 'm')
    cache.set(k1, 'r1')
    cache.set(k2, 'r2')
    expect(cache.get(k1)).toBe('r1')
    // get(k1) made k1 most-recent; k2 is now oldest
    const k3 = VisionCache.computeKey('p|b', image, promptA, 'other')
    cache.set(k3, 'r3')
    expect(cache.size).toBe(3)
    // Inserting a 4th evicts the LRU entry (k2)
    const k4 = VisionCache.computeKey('p|b', image, 'prompt4', 'm')
    cache.set(k4, 'r4')
    expect(cache.size).toBe(3)
    expect(cache.get(k2)).toBeUndefined()
    expect(cache.get(k4)).toBe('r4')
    expect(cache.get(k1)).toBe('r1')
  })

  it('expires entries after TTL', () => {
    const cache = new VisionCache(10, 0.05) // 50 ms TTL
    const key = VisionCache.computeKey('p|b', image, promptA, 'm')
    cache.set(key, 'fresh')
    expect(cache.get(key)).toBe('fresh')
    // Advance time past expiry
    const now = Date.now()
    const originalNow = Date.now
    Date.now = () => now + 200
    try {
      expect(cache.get(key)).toBeUndefined()
      expect(cache.size).toBe(0)
    } finally {
      Date.now = originalNow
    }
  })

  it('treats non-positive maxSize as disabled', () => {
    const cache = new VisionCache(0, 60)
    cache.set('k', 'v')
    expect(cache.size).toBe(0)
    const cache2 = new VisionCache(2, 0) // TTL disabled
    const key = VisionCache.computeKey('p|b', image, promptA, 'm')
    cache2.set(key, 'v')
    const now = Date.now()
    const originalNow = Date.now
    Date.now = () => now + 100_000
    try {
      expect(cache2.get(key)).toBe('v')
    } finally {
      Date.now = originalNow
    }
  })
})

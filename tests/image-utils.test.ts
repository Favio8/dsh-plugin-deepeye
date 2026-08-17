import { describe, expect, it, vi, afterEach } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseImageSource, preprocessImage } from '../src/image-utils.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('parseImageSource', () => {
  it('parses plain base64 data URIs', async () => {
    const src = 'data:image/png;base64,aGVsbG8='
    const parsed = await parseImageSource(src)
    expect(parsed.mimeType).toBe('image/png')
    expect(Buffer.from(parsed.base64Data, 'base64').toString()).toBe('hello')
  })

  it('parses data URIs with charset segments', async () => {
    const src = 'data:image/jpeg;charset=utf-8;base64,aGVsbG8='
    const parsed = await parseImageSource(src)
    expect(parsed.mimeType).toBe('image/jpeg')
    expect(Buffer.from(parsed.base64Data, 'base64').toString()).toBe('hello')
  })

  it('rejects non-image data URIs', async () => {
    await expect(
      parseImageSource('data:text/plain;base64,aGk='),
    ).rejects.toMatchObject({ code: 'image' })
  })

  it('reads local files with extension-based mime', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deepeye-test-'))
    try {
      const file = join(dir, 'shot.png')
      await writeFile(file, Buffer.from('fake-png-bytes'))
      const parsed = await parseImageSource(file)
      expect(parsed.mimeType).toBe('image/png')
      expect(parsed.base64Data).toBe(Buffer.from('fake-png-bytes').toString('base64'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reads file:// URLs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deepeye-test-'))
    try {
      const file = join(dir, 'shot.jpg')
      await writeFile(file, Buffer.from('bytes'))
      const parsed = await parseImageSource(`file:///${file.replace(/\\/g, '/')}`)
      expect(parsed.mimeType).toBe('image/jpeg')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('gives a friendly hint for missing files', async () => {
    await expect(
      parseImageSource('C:/definitely/not/here.png'),
    ).rejects.toMatchObject({ code: 'image' })
  })

  it('downloads remote images with size guard', async () => {
    const body = Buffer.from('image-bytes')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(body)
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'image/webp' },
        })
      }),
    )
    const parsed = await parseImageSource('https://example.com/a.webp')
    expect(parsed.mimeType).toBe('image/webp')
    expect(parsed.base64Data).toBe(body.toString('base64'))
  })

  it('rejects oversized remote downloads', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.alloc(4096))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      }),
    )
    await expect(
      parseImageSource('https://example.com/big.png', { maxBytes: 1024 }),
    ).rejects.toMatchObject({ code: 'image' })
  })

  it('rejects non-image content types from URLs', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('<!doctype html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      ),
    )
    await expect(
      parseImageSource('https://example.com/not-an-image'),
    ).rejects.toMatchObject({ code: 'image' })
  })
})

describe('preprocessImage', () => {
  it('falls back to the original bytes when processing fails (invalid base64)', async () => {
    const [data, mime] = await preprocessImage('not-base64!!!', 'image/png', 100, 80)
    expect(data).toBe('not-base64!!!')
    expect(mime).toBe('image/png')
  })
})

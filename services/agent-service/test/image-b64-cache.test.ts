import { chmodSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cachedEncodeImageAsDataUrl,
  loadImageB64CacheSettings,
  resetImageB64MemoryCache,
  sweepExpiredImageB64Cache,
  type ImageB64CacheSettings,
} from '../src/business/ocr/image-b64-cache'
import { encodeImageAsDataUrlUncached } from '../src/business/ocr/ocr-client'

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

describe('image b64 cache', () => {
  let dir: string
  let settings: ImageB64CacheSettings
  let png: string
  let encodes: number

  beforeEach(() => {
    resetImageB64MemoryCache()
    dir = mkdtempSync(join(tmpdir(), 'waw-b64-cache-'))
    settings = { dir, ttlMs: 30 * 24 * 60 * 60 * 1000 }
    png = join(dir, 'a.png')
    writeFileSync(png, PNG_1X1)
    encodes = 0
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function encode(path: string): string {
    encodes++
    return encodeImageAsDataUrlUncached(path)
  }

  it('同一 path+size+mtime 只编码一次', () => {
    const a = cachedEncodeImageAsDataUrl(png, encode, { settings })
    const b = cachedEncodeImageAsDataUrl(png, encode, { settings })
    expect(a).toBe(b)
    expect(a.startsWith('data:image/png;base64,')).toBe(true)
    expect(encodes).toBe(1)
  })

  it('清空内存后从磁盘命中，不重新编码', () => {
    cachedEncodeImageAsDataUrl(png, encode, { settings })
    resetImageB64MemoryCache()
    cachedEncodeImageAsDataUrl(png, encode, { settings })
    expect(encodes).toBe(1)
    const files = readdirSync(dir).filter((n) => n.endsWith('.dataurl'))
    expect(files).toHaveLength(1)
  })

  it('源文件 mtime 变化后重新编码', () => {
    cachedEncodeImageAsDataUrl(png, encode, { settings })
    const later = new Date(Date.now() + 2000)
    utimesSync(png, later, later)
    cachedEncodeImageAsDataUrl(png, encode, { settings })
    expect(encodes).toBe(2)
  })

  it('超过 TTL 的缓存文件会被扫掉', () => {
    cachedEncodeImageAsDataUrl(png, encode, { settings })
    const name = readdirSync(dir).find((n) => n.endsWith('.dataurl'))
    expect(name).toBeTruthy()
    const file = join(dir, name!)
    const old = Date.now() - settings.ttlMs - 1000
    utimesSync(file, new Date(old), new Date(old))
    expect(sweepExpiredImageB64Cache(settings)).toBe(1)
    expect(readdirSync(dir).some((n) => n.endsWith('.dataurl'))).toBe(false)
  })

  it('loadImageB64CacheSettings 使用指定目录与 30 天 TTL', () => {
    const loaded = loadImageB64CacheSettings({
      IMAGE_B64_CACHE_DIR: dir,
      IMAGE_B64_CACHE_TTL_MS: '',
    })
    expect(loaded.dir).toBe(dir)
    expect(loaded.ttlMs).toBe(30 * 24 * 60 * 60 * 1000)
  })

  it('磁盘命中时不必再读源文件', () => {
    cachedEncodeImageAsDataUrl(png, encode, { settings })
    resetImageB64MemoryCache()
    chmodSync(png, 0)
    try {
      const url = cachedEncodeImageAsDataUrl(png, encode, { settings })
      expect(url.startsWith('data:image/png;base64,')).toBe(true)
      expect(encodes).toBe(1)
    } finally {
      chmodSync(png, 0o644)
    }
  })
})

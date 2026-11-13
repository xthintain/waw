// 图片 data URL 磁盘缓存：同一 path+size+mtime 重复 read_image 时跳过再编码。
// 条目按缓存文件 mtime 滑动过期；启动与定时扫描删除超过 TTL 的文件。
import { createHash, randomBytes } from 'node:crypto'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('image-b64-cache', 'sys', 'basic')

export const DEFAULT_IMAGE_B64_CACHE_DIR = 'data/image-b64-cache'
export const DEFAULT_IMAGE_B64_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const DEFAULT_IMAGE_B64_CACHE_SWEEP_MS = 24 * 60 * 60 * 1000
const MEMORY_MAX_ENTRIES = 64
const CACHE_EXT = '.dataurl'

export type ImageB64CacheSettings = {
  dir: string
  ttlMs: number
}

type MemoryEntry = { dataUrl: string; diskPath: string }

const memory = new Map<string, MemoryEntry>()
let lastSweepAt = 0

export function loadImageB64CacheSettings(
  env: NodeJS.ProcessEnv = process.env,
): ImageB64CacheSettings {
  const rawDir = (env.IMAGE_B64_CACHE_DIR ?? DEFAULT_IMAGE_B64_CACHE_DIR).trim()
  const dir = resolve(rawDir || DEFAULT_IMAGE_B64_CACHE_DIR)
  const ttlRaw = (env.IMAGE_B64_CACHE_TTL_MS ?? String(DEFAULT_IMAGE_B64_CACHE_TTL_MS)).trim()
  const ttlMs = Number(ttlRaw)
  return {
    dir,
    ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_IMAGE_B64_CACHE_TTL_MS,
  }
}

export function imageB64CacheKey(absPath: string, size: number, mtimeMs: number): string {
  return createHash('sha256').update(`${absPath}\0${size}\0${mtimeMs}`).digest('hex')
}

function memoryGet(key: string): MemoryEntry | undefined {
  const hit = memory.get(key)
  if (!hit) return undefined
  memory.delete(key)
  memory.set(key, hit)
  return hit
}

function memorySet(key: string, entry: MemoryEntry): void {
  if (memory.has(key)) memory.delete(key)
  memory.set(key, entry)
  while (memory.size > MEMORY_MAX_ENTRIES) {
    const oldest = memory.keys().next().value
    if (oldest === undefined) break
    memory.delete(oldest)
  }
}

export function resetImageB64MemoryCache(): void {
  memory.clear()
}

function cacheFilePath(dir: string, key: string): string {
  return join(dir, `${key}${CACHE_EXT}`)
}

function isFresh(mtimeMs: number, ttlMs: number, now: number): boolean {
  return now - mtimeMs <= ttlMs
}

function tryReadDisk(file: string, ttlMs: number, now: number): string | null {
  try {
    const st = statSync(file)
    if (!st.isFile() || !isFresh(st.mtimeMs, ttlMs, now)) return null
    const text = readFileSync(file, 'utf8').trim()
    if (!text.startsWith('data:') || !text.includes(';base64,')) return null
    utimesSync(file, new Date(now), new Date(now))
    return text
  } catch {
    return null
  }
}

function atomicWrite(file: string, dataUrl: string): void {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(tmp, dataUrl, 'utf8')
  renameSync(tmp, file)
}

export function sweepExpiredImageB64Cache(
  settings: ImageB64CacheSettings = loadImageB64CacheSettings(),
  now = Date.now(),
): number {
  let removed = 0
  let entries: string[]
  try {
    entries = readdirSync(settings.dir)
  } catch {
    lastSweepAt = now
    return 0
  }
  for (const name of entries) {
    const full = join(settings.dir, name)
    const staleTmp = name.endsWith('.tmp')
    const cached = name.endsWith(CACHE_EXT)
    if (!staleTmp && !cached) continue
    try {
      const st = statSync(full)
      const maxAge = staleTmp ? Math.min(settings.ttlMs, 24 * 60 * 60 * 1000) : settings.ttlMs
      if (!isFresh(st.mtimeMs, maxAge, now)) {
        unlinkSync(full)
        removed++
      }
    } catch {
      // 并发删除忽略
    }
  }
  lastSweepAt = now
  if (removed > 0) {
    log.info(
      { removed, dir: settings.dir, event: 'image-b64-cache.sweep' },
      'image b64 cache sweep',
    )
  }
  return removed
}

export function maybeSweepImageB64Cache(
  settings: ImageB64CacheSettings,
  now = Date.now(),
  minIntervalMs = DEFAULT_IMAGE_B64_CACHE_SWEEP_MS,
): void {
  if (now - lastSweepAt < minIntervalMs) return
  sweepExpiredImageB64Cache(settings, now)
}

export function cachedEncodeImageAsDataUrl(
  imagePath: string,
  encode: (absPath: string) => string,
  options?: { settings?: ImageB64CacheSettings; now?: number },
): string {
  const settings = options?.settings ?? loadImageB64CacheSettings()
  const now = options?.now ?? Date.now()
  maybeSweepImageB64Cache(settings, now)

  const absPath = resolve(imagePath)
  const st = statSync(absPath)
  const key = imageB64CacheKey(absPath, st.size, st.mtimeMs)
  const mem = memoryGet(key)
  if (mem) {
    log.debug({ event: 'image-b64-cache.hit', store: 'memory' }, 'image b64 cache hit')
    return mem.dataUrl
  }

  const diskPath = cacheFilePath(settings.dir, key)
  const fromDisk = tryReadDisk(diskPath, settings.ttlMs, now)
  if (fromDisk) {
    memorySet(key, { dataUrl: fromDisk, diskPath })
    log.debug({ event: 'image-b64-cache.hit', store: 'disk' }, 'image b64 cache hit')
    return fromDisk
  }

  const dataUrl = encode(absPath)
  try {
    mkdirSync(settings.dir, { recursive: true })
    atomicWrite(diskPath, dataUrl)
    memorySet(key, { dataUrl, diskPath })
    log.debug({ event: 'image-b64-cache.miss' }, 'image b64 cache store')
  } catch (err) {
    log.warn(
      {
        err: err instanceof Error ? err.message : String(err),
        event: 'image-b64-cache.write-failed',
      },
      'image b64 cache write failed',
    )
  }
  return dataUrl
}

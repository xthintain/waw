// Minimal ZIP reader: store / deflate entries only.
// Rejects encrypted entries, symlinks, path traversal and ZIP64; entry count,
// per-entry size and total size are bounded both before and after inflating.
import { inflateRawSync } from 'node:zlib'
import { hasControlChars, unsafeArchiveSegmentReason } from './path-safety.js'

export interface ZipLimits {
  /** Maximum number of entries. */
  maxEntries?: number
  /** Maximum uncompressed size of one entry. */
  maxEntryBytes?: number
  /** Maximum uncompressed size of all entries together. */
  maxTotalBytes?: number
}

export interface ZipEntry {
  /** Normalized relative path: `/`-separated, no `./`, no `..`. */
  path: string
  isDir: boolean
  data: Buffer
}

/**
 * A multi-book monorepo is not an attack: `anthropics/skills` is 543 entries.
 * The entry cap only bounds bookkeeping; the real bomb defence is the
 * uncompressed-size cap below, which is checked before and after inflating.
 */
const DEFAULT_MAX_ENTRIES = 2000
const DEFAULT_MAX_ENTRY_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024

const EOCD_SIG = 0x06054b50
const CEN_SIG = 0x02014b50
const LOC_SIG = 0x04034b50
const S_IFMT = 0o170000
const S_IFLNK = 0o120000
const EOCD_MIN_SIZE = 22
const MAX_COMMENT = 0xffff

export function readZip(buf: Buffer, limits: ZipLimits = {}): ZipEntry[] {
  const maxEntries = limits.maxEntries ?? DEFAULT_MAX_ENTRIES
  const maxEntryBytes = limits.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES
  const maxTotalBytes = limits.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES

  const eocd = findEocd(buf)
  const entryCount = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  const cdSize = buf.readUInt32LE(eocd + 12)
  if (entryCount === 0xffff || cdOffset === 0xffffffff) {
    throw new Error('不支持 ZIP64 压缩包')
  }
  if (entryCount > maxEntries) {
    throw new Error(`压缩包条目过多（${entryCount} > ${maxEntries}）`)
  }
  if (cdOffset + cdSize > buf.length) throw new Error('ZIP 中央目录越界')

  const entries: ZipEntry[] = []
  const seen = new Set<string>()
  let totalBytes = 0
  let cursor = cdOffset

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== CEN_SIG) {
      throw new Error('ZIP 中央目录损坏')
    }
    const flags = buf.readUInt16LE(cursor + 8)
    const method = buf.readUInt16LE(cursor + 10)
    const compressedSize = buf.readUInt32LE(cursor + 20)
    const uncompressedSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const externalAttrs = buf.readUInt32LE(cursor + 38)
    const localOffset = buf.readUInt32LE(cursor + 42)
    const nameEnd = cursor + 46 + nameLen
    if (nameEnd > buf.length) throw new Error('ZIP 条目名越界')
    const rawName = buf.subarray(cursor + 46, nameEnd).toString('utf8')

    if ((flags & 0x1) !== 0) throw new Error(`压缩包包含加密条目：${rawName}`)
    const mode = externalAttrs >>> 16
    if ((mode & S_IFMT) === S_IFLNK) throw new Error(`压缩包包含符号链接：${rawName}`)

    const path = normalizeEntryPath(rawName)
    const isDir = rawName.endsWith('/')
    if (path) {
      if (seen.has(path)) throw new Error(`压缩包包含重复路径：${path}`)
      seen.add(path)
      if (!isDir) {
        if (method !== 0 && method !== 8) {
          throw new Error(`不支持的 ZIP 压缩方式 ${method}：${path}`)
        }
        if (uncompressedSize > maxEntryBytes) {
          throw new Error(`压缩包条目过大（${path}）`)
        }
        totalBytes += uncompressedSize
        if (totalBytes > maxTotalBytes) throw new Error('压缩包解压后体积超过上限')
        const data = readEntryData(buf, localOffset, compressedSize, uncompressedSize, method)
        entries.push({ path, isDir: false, data })
      } else {
        entries.push({ path, isDir: true, data: Buffer.alloc(0) })
      }
    }
    cursor = nameEnd + extraLen + commentLen
  }

  return entries
}

function findEocd(buf: Buffer): number {
  if (buf.length < EOCD_MIN_SIZE) throw new Error('不是有效的 ZIP 压缩包')
  const floor = Math.max(0, buf.length - EOCD_MIN_SIZE - MAX_COMMENT)
  for (let i = buf.length - EOCD_MIN_SIZE; i >= floor; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i
  }
  throw new Error('不是有效的 ZIP 压缩包')
}

function normalizeEntryPath(raw: string): string | null {
  if (hasControlChars(raw)) {
    throw new Error(`压缩包条目名包含控制字符：${JSON.stringify(raw)}`)
  }
  const unified = raw.replace(/\\/g, '/')
  if (unified.startsWith('/') || /^[A-Za-z]:/.test(unified)) {
    throw new Error(`压缩包包含绝对路径：${raw}`)
  }
  const parts: string[] = []
  for (const part of unified.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') throw new Error(`压缩包包含路径穿越：${raw}`)
    const reason = unsafeArchiveSegmentReason(part)
    if (reason) throw new Error(`压缩包包含不安全的路径段（${reason}）：${raw}`)
    parts.push(part)
  }
  return parts.length > 0 ? parts.join('/') : null
}

function readEntryData(
  buf: Buffer,
  localOffset: number,
  compressedSize: number,
  uncompressedSize: number,
  method: number,
): Buffer {
  if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOC_SIG) {
    throw new Error('ZIP 本地文件头损坏')
  }
  const nameLen = buf.readUInt16LE(localOffset + 26)
  const extraLen = buf.readUInt16LE(localOffset + 28)
  const dataStart = localOffset + 30 + nameLen + extraLen
  const dataEnd = dataStart + compressedSize
  if (dataEnd > buf.length) throw new Error('ZIP 文件数据越界')
  const raw = buf.subarray(dataStart, dataEnd)
  const data =
    method === 0
      ? Buffer.from(raw)
      : inflateRawSync(raw, { maxOutputLength: Math.max(uncompressedSize, 1) })
  if (data.length !== uncompressedSize) throw new Error('ZIP 条目大小校验失败')
  return data
}

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Sha256, sha256BytesHex, sha256ChunksHex } from '../src/lib/sha256'
import { sha256BlobHex, sha256Hex } from '../src/services/upload'

const enc = new TextEncoder()

// jsdom 的 Blob 没有 arrayBuffer()（浏览器有）。这里给 fallback 测试造一个
// 只实现 size/slice().arrayBuffer() 的 Blob 替身，保持用例与平台无关。
function blobOf(text: string): Blob {
  const bytes = enc.encode(text)
  const fake = {
    size: bytes.length,
    slice(start: number, end: number) {
      return { arrayBuffer: async (): Promise<ArrayBuffer> => bytes.slice(start, end).buffer }
    },
  }
  return fake as unknown as Blob
}

const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
// 56 字节：正好压到 padding 的边界（1 + 55 需要跨块）
const PADDING_BOUNDARY = 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'
const PADDING_BOUNDARY_DIGEST = '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pure JS SHA-256', () => {
  it('matches known vectors', () => {
    expect(sha256BytesHex(enc.encode(''))).toBe(EMPTY)
    expect(sha256BytesHex(enc.encode('abc'))).toBe(ABC)
    expect(sha256BytesHex(enc.encode(PADDING_BOUNDARY))).toBe(PADDING_BOUNDARY_DIGEST)
  })

  it('incremental updates equal a single update', () => {
    const data = enc.encode(PADDING_BOUNDARY)
    const hasher = new Sha256()
    hasher.update(data.subarray(0, 7))
    hasher.update(data.subarray(7, 33))
    hasher.update(data.subarray(33))
    expect(hasher.digestHex()).toBe(PADDING_BOUNDARY_DIGEST)
  })

  it('hashes across chunk boundaries', () => {
    const chunks = Array.from({ length: 1000 }, () => enc.encode('a'))
    expect(sha256ChunksHex(chunks)).toBe(
      '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3',
    )
  })
})

describe('upload sha256 fallback', () => {
  it('hashes a Blob in chunks', async () => {
    expect(await sha256BlobHex(blobOf('abc'))).toBe(ABC)
    expect(await sha256BlobHex(blobOf(''))).toBe(EMPTY)
  })

  it('falls back to pure JS when crypto.subtle is unavailable', async () => {
    // 非安全上下文（http://<主机名>:8080）里 subtle 为 undefined。
    vi.stubGlobal('crypto', {})
    expect(await sha256Hex(blobOf('abc'))).toBe(ABC)
  })
})

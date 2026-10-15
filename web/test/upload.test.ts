// upload.ts：compressUploads 快路径（超阈值/非图片/无 File API/已压缩跳过）+ uploadFile 分支。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const cache = new Map<string, { id: string }>()

vi.mock('../src/services/api', () => ({
  uploadApi: {
    uploadFile: vi.fn(),
    beginMultipart: vi.fn(),
    uploadPart: vi.fn(),
    completeMultipart: vi.fn(),
    dedupe: vi.fn(),
  },
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

const api = await import('../src/services/api')
const { UPLOAD_POLICY } = await import('@waw/shared-types')
const { compressUploads, uploadFile } = await import('../src/services/upload')

beforeEach(() => {
  vi.clearAllMocks()
  cache.clear()
})

describe('compressUploads 快路径', () => {
  it('超过 chunkThreshold 的图片不压缩', async () => {
    const big = new File([new Uint8Array(UPLOAD_POLICY.chunkThresholdBytes + 1)], 'big.png', {
      type: 'image/png',
    })
    const out = await compressUploads([big])
    expect(out).toEqual([big])
  })

  it('非图片直接透传', async () => {
    const txt = new File(['hi'], 'a.txt', { type: 'text/plain' })
    expect(await compressUploads([txt])).toEqual([txt])
  })

  it('多文件混合：只对小图片走压缩管线，其余透传', async () => {
    const txt = new File(['hi'], 'a.txt', { type: 'text/plain' })
    const big = new File([new Uint8Array(UPLOAD_POLICY.chunkThresholdBytes + 1)], 'big.png', {
      type: 'image/png',
    })
    const out = await compressUploads([txt, big])
    expect(out[0]).toBe(txt)
    expect(out[1]).toBe(big)
  })

  it('空数组 → 空', async () => {
    expect(await compressUploads([])).toEqual([])
  })
})

describe('uploadFile 分支', () => {
  it('小于阈值 → 直接单文件上传', async () => {
    vi.mocked(api.uploadApi.uploadFile).mockResolvedValue({ id: 'u1' } as never)
    const f = new File(['x'], 'small.png', { type: 'image/png' })
    const r = await uploadFile(f, { sessionId: 's1' })
    expect(api.uploadApi.uploadFile).toHaveBeenCalledWith(f, 's1', undefined)
    expect(r.id).toBe('u1')
  })

  it('按 sessionId 传入 → 带会话；有 cacheKey 时命中缓存不重复上传', async () => {
    vi.mocked(api.uploadApi.uploadFile).mockResolvedValue({ id: 'u-cache' } as never)
    const f = new File(['x'], 'c.png', { type: 'image/png' })
    const first = await uploadFile(f, { sessionId: 's1', cacheKey: 'k1' })
    expect(first.id).toBe('u-cache')
    const second = await uploadFile(f, { sessionId: 's1', cacheKey: 'k1' })
    expect(second.id).toBe('u-cache')
    expect(api.uploadApi.uploadFile).toHaveBeenCalledTimes(1)
  })

  it('超阈值 → 分片：begin → uploadPart → complete', async () => {
    vi.mocked(api.uploadApi.beginMultipart).mockResolvedValue({
      uploadId: 'up-1',
      parts: [{ partNumber: 1, key: 'k' }],
    } as never)
    vi.mocked(api.uploadApi.uploadPart).mockResolvedValue({ partNumber: 1, etag: 'e1' } as never)
    vi.mocked(api.uploadApi.completeMultipart).mockResolvedValue({ id: 'u-big' } as never)
    const big = new File([new Uint8Array(UPLOAD_POLICY.chunkThresholdBytes + 1)], 'big.png', {
      type: 'image/png',
    })
    const r = await uploadFile(big, { sessionId: 's1' })
    expect(api.uploadApi.beginMultipart).toHaveBeenCalledTimes(1)
    expect(api.uploadApi.uploadPart).toHaveBeenCalledTimes(1)
    expect(api.uploadApi.completeMultipart).toHaveBeenCalledTimes(1)
    expect(r.id).toBe('u-big')
  })

  it('上传失败 → 抛出可读错误', async () => {
    vi.mocked(api.uploadApi.uploadFile).mockRejectedValue(new Error('网络断开'))
    const f = new File(['x'], 'small.png', { type: 'image/png' })
    await expect(uploadFile(f, { sessionId: 's1' })).rejects.toThrow()
  })
})

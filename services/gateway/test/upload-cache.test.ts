// 附件元数据快照：单条写入必须合并而非覆盖整份快照。
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Attachment } from '@waw/shared-types'
import { AttachmentCache, type AttachmentCacheRecord } from '../src/business/upload-cache'

const renameFailure = vi.hoisted(() => ({ enabled: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (renameFailure.enabled) throw new Error('EPERM: operation not permitted')
      return actual.renameSync(from, to)
    },
  }
})

function tempCacheFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'waw-cache-')), 'attachments.json')
}

function rec(id: string, status: Attachment['status'] = 'ready'): AttachmentCacheRecord {
  return {
    id,
    userId: 'u1',
    filename: `${id}.txt`,
    contentType: 'text/plain',
    size: 1,
    status,
    createdAt: new Date(0).toISOString(),
    objectKey: `u/u1/${id}/${id}.txt`,
  }
}

describe('AttachmentCache.save', () => {
  it('连续写入单条时保留其它附件记录（不再覆盖整份快照）', () => {
    const cache = new AttachmentCache(tempCacheFile())
    cache.save({ a: rec('a', 'uploading') })
    cache.save({ b: rec('b') })

    const loaded = cache.load()
    expect(Object.keys(loaded).sort()).toEqual(['a', 'b'])
    expect(loaded.a?.status).toBe('uploading')
  })

  it('同一 id 再次写入时以新记录为准', () => {
    const cache = new AttachmentCache(tempCacheFile())
    cache.save({ a: rec('a', 'uploading') })
    cache.save({ a: rec('a', 'ready') })
    expect(cache.load().a?.status).toBe('ready')
  })

  it('renameSync 失败时回退直接写最终文件（Windows 目标被占用）', () => {
    const file = tempCacheFile()
    const cache = new AttachmentCache(file)
    cache.save({ a: rec('a') })

    renameFailure.enabled = true
    try {
      cache.save({ b: rec('b') })
    } finally {
      renameFailure.enabled = false
    }

    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      attachments: Record<string, AttachmentCacheRecord>
    }
    expect(Object.keys(saved.attachments).sort()).toEqual(['a', 'b'])
    expect(cache.load().b?.id).toBe('b')
  })
})

// 上传策略与本地对象存储单测。
import { describe, expect, it } from 'vitest'
import { UPLOAD_POLICY } from '@waw/shared-types'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { UploadService } from '../src/business/upload.service'
import {
  UploadPolicyError,
  assertUploadAllowed,
  chooseMode,
  partCountFor,
} from '../src/business/upload-policy'
import { createObjectStorage, streamToBuffer } from '../src/business/object-storage'
import { AttachmentCache } from '../src/business/upload-cache'

function memCache(): AttachmentCache {
  return new AttachmentCache(
    join(tmpdir(), `waw-cache-${Math.random().toString(36).slice(2)}.json`),
  )
}

describe('upload-policy', () => {
  it('小文件 direct，大文件 multipart', () => {
    expect(chooseMode(1024)).toBe('direct')
    expect(chooseMode(UPLOAD_POLICY.chunkThresholdBytes + 1)).toBe('multipart')
    expect(partCountFor(UPLOAD_POLICY.partSizeBytes * 2 + 1)).toBe(3)
  })

  it('拒绝超大与非法 MIME', () => {
    expect(() =>
      assertUploadAllowed({
        filename: 'a.bin',
        size: UPLOAD_POLICY.maxFileBytes + 1,
        contentType: 'application/pdf',
      }),
    ).toThrow(UploadPolicyError)
    expect(() =>
      assertUploadAllowed({ filename: 'x.exe', size: 10, contentType: 'application/x-msdownload' }),
    ).toThrow(UploadPolicyError)
  })
})

describe('UploadService local', () => {
  it('直传 → complete → 可读；同 hash 秒传', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-up-'))
    const storage = createObjectStorage({ UPLOAD_LOCAL_DIR: dir }, pino({ level: 'silent' }))
    expect(storage.kind).toBe('local')
    const svc = new UploadService(storage, pino({ level: 'silent' }), '/api', memCache())
    const body = Buffer.from('hello-upload')
    const hash = svc.hashBuffer(body)
    const init = svc.init('u1', {
      filename: 'hello.txt',
      size: body.length,
      contentType: 'text/plain',
      contentHash: hash,
    })
    expect(init.mode).toBe('direct')
    expect(init.deduped).toBeFalsy()
    await svc.putDirect('u1', init.attachmentId, body, 'text/plain')
    const done = await svc.complete('u1', init.attachmentId, { contentHash: hash })
    expect(done.status).toBe('ready')
    const { stream } = await svc.openStream('u1', done.id)
    expect((await streamToBuffer(stream)).toString()).toBe('hello-upload')

    const again = svc.init('u1', {
      filename: 'hello.txt',
      size: body.length,
      contentType: 'text/plain',
      contentHash: hash,
    })
    expect(again.deduped).toBe(true)
    expect(again.attachment?.id).toBe(done.id)
    rmSync(dir, { recursive: true, force: true })
  })

  it('分块合并 composeObjects', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-up-'))
    const storage = createObjectStorage({ UPLOAD_LOCAL_DIR: dir }, pino({ level: 'silent' }))
    const a = Buffer.from('AAAA')
    const b = Buffer.from('BBBB')
    await storage.putObject('p1', a, a.length, 'application/octet-stream')
    await storage.putObject('p2', b, b.length, 'application/octet-stream')
    await storage.composeObjects('out', ['p1', 'p2'], 'text/plain')
    const merged = await streamToBuffer(await storage.getObject('out'))
    expect(merged.toString()).toBe('AAAABBBB')
    rmSync(dir, { recursive: true, force: true })
  })

  it('重启后：缓存快照恢复元数据（本地盘）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-up-'))
    const cacheFile = join(tmpdir(), `waw-cache-${Math.random().toString(36).slice(2)}.json`)
    const storage = createObjectStorage({ UPLOAD_LOCAL_DIR: dir }, pino({ level: 'silent' }))
    const cache = new AttachmentCache(cacheFile)

    // 第一个“进程”：上传并 complete
    const svc1 = new UploadService(storage, pino({ level: 'silent' }), '/api', cache)
    const body = Buffer.from('persist-me')
    const init = svc1.init('u1', {
      filename: 'p.txt',
      size: body.length,
      contentType: 'text/plain',
    })
    await svc1.putDirect('u1', init.attachmentId, body, 'text/plain')
    await svc1.complete('u1', init.attachmentId, {})
    const id = init.attachmentId

    // 第二个“进程”：新的 UploadService（内存清空），同一 storage + 同一 cache 文件
    const svc2 = new UploadService(
      storage,
      pino({ level: 'silent' }),
      '/api',
      new AttachmentCache(cacheFile),
    )
    const got = await svc2.get('u1', id)
    expect(got.status).toBe('ready')
    expect(got.filename).toBe('p.txt')
    const { stream } = await svc2.openStream('u1', id)
    expect((await streamToBuffer(stream)).toString()).toBe('persist-me')
    rmSync(dir, { recursive: true, force: true })
    rmSync(cacheFile, { recursive: true, force: true })
  })

  it('重启后：多个附件的元数据都能从同一快照恢复', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-up-'))
    const cacheFile = join(tmpdir(), `waw-cache-${Math.random().toString(36).slice(2)}.json`)
    const storage = createObjectStorage({ UPLOAD_LOCAL_DIR: dir }, pino({ level: 'silent' }))
    const cache = new AttachmentCache(cacheFile)

    const svc1 = new UploadService(storage, pino({ level: 'silent' }), '/api', cache)
    const ids: string[] = []
    for (const name of ['a.txt', 'b.txt']) {
      const body = Buffer.from(`body-${name}`)
      const init = svc1.init('u1', { filename: name, size: body.length, contentType: 'text/plain' })
      await svc1.putDirect('u1', init.attachmentId, body, 'text/plain')
      await svc1.complete('u1', init.attachmentId, {})
      ids.push(init.attachmentId)
    }

    // 快照本身必须同时含两个 id：这是「合并写」修复的判定点。
    expect(Object.keys(new AttachmentCache(cacheFile).load()).sort()).toEqual([...ids].sort())

    // 删除磁盘对象，使 diskFallback 不可用（模拟 MinIO：findLocalByAttachmentId 恒 null），
    // 从而只能凭缓存快照恢复元数据。
    rmSync(dir, { recursive: true, force: true })

    // 第二个“进程”：只凭快照恢复，两个附件都必须在
    const svc2 = new UploadService(
      storage,
      pino({ level: 'silent' }),
      '/api',
      new AttachmentCache(cacheFile),
    )
    expect((await svc2.get('u1', ids[0] ?? '')).filename).toBe('a.txt')
    expect((await svc2.get('u1', ids[1] ?? '')).filename).toBe('b.txt')
    rmSync(dir, { recursive: true, force: true })
    rmSync(cacheFile, { recursive: true, force: true })
  })

  it('缓存也丢（文件被清）时：本地盘扫描重建（disk fallback）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-up-'))
    const storage = createObjectStorage({ UPLOAD_LOCAL_DIR: dir }, pino({ level: 'silent' }))
    const cache = new AttachmentCache(
      join(tmpdir(), `waw-cache-${Math.random().toString(36).slice(2)}.json`),
    )
    const svc1 = new UploadService(storage, pino({ level: 'silent' }), '/api', cache)
    const body = Buffer.from('disk-fallback')
    const init = svc1.init('u1', {
      filename: 'df.txt',
      size: body.length,
      contentType: 'text/plain',
    })
    await svc1.putDirect('u1', init.attachmentId, body, 'text/plain')
    await svc1.complete('u1', init.attachmentId, {})
    const id = init.attachmentId

    // 第三个“进程”：新的 cache 文件（相当于快照丢失），但磁盘文件还在
    const svc3 = new UploadService(storage, pino({ level: 'silent' }), '/api', memCache())
    const got = await svc3.get('u1', id)
    expect(got.status).toBe('ready')
    expect(got.filename).toBe('df.txt')
    const { stream } = await svc3.openStream('u1', id)
    expect((await streamToBuffer(stream)).toString()).toBe('disk-fallback')
    rmSync(dir, { recursive: true, force: true })
  })
})

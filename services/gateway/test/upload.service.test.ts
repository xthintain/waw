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
    const svc = new UploadService(storage, pino({ level: 'silent' }), '/api')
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
})

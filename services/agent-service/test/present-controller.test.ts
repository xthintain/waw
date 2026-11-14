import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { NotFoundException } from '@nestjs/common'
import { afterEach, describe, expect, it } from 'vitest'
import { PresentController } from '../src/api/present.controller'
import { presentArtifactStore } from '../src/business/tools/builtin/present-artifact.store'

function mockReply() {
  const headers: Record<string, string> = {}
  const sent: unknown[] = []
  return {
    headers,
    sent,
    header(k: string, v: string) {
      headers[k] = v
      return this
    },
    send(body: unknown) {
      sent.push(body)
      return this
    },
  }
}

describe('PresentController', () => {
  afterEach(() => {
    presentArtifactStore.dropNow('call-preview')
  })

  it('无 JWT 返回 404', () => {
    const c = new PresentController()
    expect(() =>
      c.get({ user: undefined, headers: {} } as never, 'call-preview', 'i1', mockReply() as never),
    ).toThrow(NotFoundException)
  })

  it('工作区文件命中后设置 content-type 并 send', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-present-ctl-'))
    const file = join(root, 'shot.png')
    writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const put = presentArtifactStore.put('call-preview', 'i1', {
      userId: 'u1',
      mime: 'image/png',
      filename: 'shot.png',
      roots: [root],
      sessionId: 's1',
      requestId: 'r1',
      itemKind: 'image',
      origin: 'workspace',
      relPath: 'shot.png',
      source: 'path',
      absPath: file,
      size: 4,
    })
    expect(put.ok).toBe(true)
    const reply = mockReply()
    const c = new PresentController()
    c.get(
      {
        user: { sub: 'u1' },
        headers: { 'x-request-id': 'r1' },
      } as never,
      'call-preview',
      'i1',
      reply as never,
    )
    expect(reply.headers['content-type']).toBe('image/png')
    expect(reply.sent).toHaveLength(1)
  })

  it('其他用户不能读预览', () => {
    presentArtifactStore.put('call-preview', 'i1', {
      userId: 'u1',
      mime: 'image/png',
      filename: 'x.png',
      roots: ['/tmp'],
      itemKind: 'image',
      origin: 'data_url',
      source: 'bytes',
      body: Buffer.from('x'),
    })
    const c = new PresentController()
    expect(() =>
      c.get(
        { user: { sub: 'u2' }, headers: {} } as never,
        'call-preview',
        'i1',
        mockReply() as never,
      ),
    ).toThrow(NotFoundException)
  })
})

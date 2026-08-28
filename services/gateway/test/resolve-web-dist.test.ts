import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveWebDist } from '../src/shared/resolve-web-dist'

describe('resolveWebDist', () => {
  it('WEB_DIST 指向含 index.html 的目录时返回该路径', () => {
    const dir = join(tmpdir(), `waw-web-dist-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<html></html>')
    expect(resolveWebDist({ WEB_DIST: dir }, '/tmp')).toBe(dir)
  })

  it('目录不存在时返回 null', () => {
    expect(resolveWebDist({ WEB_DIST: '/no/such/web-dist' }, '/tmp')).toBeNull()
  })
})

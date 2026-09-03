import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureBdyConfigHome } from '../src/business/bdy/bdy-config'

const prevHome = process.env.BDY_CONFIG_HOME
const prevAk = process.env.BDY_APP_KEY
const prevSk = process.env.BDY_SECRET_KEY

afterEach(() => {
  if (prevHome === undefined) delete process.env.BDY_CONFIG_HOME
  else process.env.BDY_CONFIG_HOME = prevHome
  if (prevAk === undefined) delete process.env.BDY_APP_KEY
  else process.env.BDY_APP_KEY = prevAk
  if (prevSk === undefined) delete process.env.BDY_SECRET_KEY
  else process.env.BDY_SECRET_KEY = prevSk
})

describe('ensureBdyConfigHome', () => {
  it('把环境里的 AK/SK 写入项目配置目录', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-bdy-'))
    process.env.BDY_CONFIG_HOME = dir
    process.env.BDY_APP_KEY = 'test-ak'
    process.env.BDY_SECRET_KEY = 'test-sk'
    const home = ensureBdyConfigHome()
    expect(home).toBe(dir)
    const parsed = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      app_key: string
      secret_key: string
    }
    expect(parsed.app_key).toBe('test-ak')
    expect(parsed.secret_key).toBe('test-sk')
  })

  it('已有 AppKey 时不覆盖用户 token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-bdy-'))
    process.env.BDY_CONFIG_HOME = dir
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ app_key: 'ak', secret_key: 'sk', access_token: 'keep-me' }),
    )
    process.env.BDY_APP_KEY = 'other'
    process.env.BDY_SECRET_KEY = 'other'
    ensureBdyConfigHome()
    const parsed = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      access_token: string
    }
    expect(parsed.access_token).toBe('keep-me')
  })
})

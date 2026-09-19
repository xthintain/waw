// config 解析：DATABASE_URL 缺省必须指向 auth schema；bootstrap 从服务根 .env 读。
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AUTH_SERVICE_ROOT, bootstrapEnv, resolveDatabaseUrl } from '../src/config/config'

const ENV_KEYS = [
  'DATABASE_URL',
  'POSTGRES_USER',
  'POSTGRES_PASSWORD',
  'POSTGRES_HOST',
  'POSTGRES_PORT',
  'POSTGRES_DB',
] as const

describe('resolveDatabaseUrl / bootstrapEnv', () => {
  const backup: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      backup[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const prev = backup[key]
      if (prev === undefined) delete process.env[key]
      else process.env[key] = prev
    }
  })

  it('无 DATABASE_URL 时按 POSTGRES_* 拼接且 schema=auth（对齐 .env.example）', () => {
    process.env.POSTGRES_USER = 'u'
    process.env.POSTGRES_PASSWORD = 'p'
    process.env.POSTGRES_HOST = 'db.local'
    process.env.POSTGRES_PORT = '6543'
    process.env.POSTGRES_DB = 'waw'
    expect(resolveDatabaseUrl()).toBe('postgresql://u:p@db.local:6543/waw?schema=auth')
  })

  it('已有 DATABASE_URL 时原样使用', () => {
    process.env.DATABASE_URL = 'postgresql://x:y@h:1/db?schema=custom'
    expect(resolveDatabaseUrl()).toBe('postgresql://x:y@h:1/db?schema=custom')
  })

  it('bootstrapEnv 从服务根目录 .env 读取 DATABASE_URL（不是 dist/.env）', () => {
    const serviceRoot = mkdtempSync(join(tmpdir(), 'waw-auth-cfg-'))
    writeFileSync(
      join(serviceRoot, '.env'),
      'DATABASE_URL=postgresql://svc:pw@localhost:5432/agent_workspace?schema=auth\n',
      'utf8',
    )
    bootstrapEnv(serviceRoot)
    expect(process.env.DATABASE_URL).toBe(
      'postgresql://svc:pw@localhost:5432/agent_workspace?schema=auth',
    )
  })

  it('AUTH_SERVICE_ROOT 指向 auth-service 包根', () => {
    expect(AUTH_SERVICE_ROOT.replaceAll('\\', '/')).toMatch(/\/services\/auth-service$/)
  })
})

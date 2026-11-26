// bootstrapEnv 默认参数必须从服务根（而不是 dist/）起步：服务根 .env → 仓库根（上两级）.env。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_SERVICE_ROOT, bootstrapEnv } from '../src/config/config'

const virtualFiles = vi.hoisted(() => new Map<string, string>())

const normalize = (path: string): string => path.replaceAll('\\', '/').toLowerCase()

// 只为「不传参」用例提供虚拟 .env；其余读盘走真实 fs（临时目录用例）。
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    existsSync: (path: string) => virtualFiles.has(normalize(path)) || actual.existsSync(path),
    readFileSync: (path: string, encoding: BufferEncoding) => {
      const hit = virtualFiles.get(normalize(path))
      if (hit !== undefined) return hit
      return actual.readFileSync(path, encoding)
    },
  }
})

const ENV_KEYS = ['DATABASE_URL', 'AUTH_BOOTSTRAP_PROBE'] as const

describe('bootstrapEnv 默认路径', () => {
  const backup: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      backup[key] = process.env[key]
      delete process.env[key]
    }
    virtualFiles.clear()
  })

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const prev = backup[key]
      if (prev === undefined) delete process.env[key]
      else process.env[key] = prev
    }
    virtualFiles.clear()
  })

  it('不传参时以服务根为基准，并能读到仓库根 .env', () => {
    const repoRoot = resolve(AUTH_SERVICE_ROOT, '..', '..')
    virtualFiles.set(normalize(join(repoRoot, '.env')), 'AUTH_BOOTSTRAP_PROBE=from-repo-root\n')

    bootstrapEnv()

    expect(process.env.AUTH_BOOTSTRAP_PROBE).toBe('from-repo-root')
  })

  it('给定服务根时向上两级读仓库根 .env（临时目录构造）', () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'waw-repo-'))
    const serviceRoot = join(repoRoot, 'services', 'auth-service')
    mkdirSync(serviceRoot, { recursive: true })
    writeFileSync(join(serviceRoot, '.env'), 'AUTH_BOOTSTRAP_PROBE=from-service\n', 'utf8')
    writeFileSync(
      join(repoRoot, '.env'),
      'DATABASE_URL=postgresql://tmp:pw@localhost:5432/agent_workspace?schema=auth\n',
      'utf8',
    )
    try {
      bootstrapEnv(serviceRoot)
      expect(process.env.AUTH_BOOTSTRAP_PROBE).toBe('from-service')
      expect(process.env.DATABASE_URL).toBe(
        'postgresql://tmp:pw@localhost:5432/agent_workspace?schema=auth',
      )
    } finally {
      rmSync(repoRoot, { recursive: true, force: true })
    }
  })
})

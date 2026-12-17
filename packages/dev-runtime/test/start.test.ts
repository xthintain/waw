import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { describe, it } from 'node:test'
import { bootstrapEnvContent, validateJwtSecret } from '../src/env.js'
import type { SpawnedService } from '../src/processes.js'
import { runStart, type StartDeps } from '../src/start.js'

function fakeService(name: string, pid: number): SpawnedService {
  return { name, pid, child: { pid } as unknown as ChildProcess }
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

function readRuntimeEmbeddedFlag(path: string): boolean | undefined {
  if (!existsSync(path)) return undefined
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { embeddedPostgres?: boolean }
  return parsed.embeddedPostgres
}

describe('validateJwtSecret', () => {
  it('rejects missing, short and public example secrets', () => {
    assert.match(validateJwtSecret(undefined) ?? '', /required/)
    assert.match(validateJwtSecret('change-me-to-a-long-random-string') ?? '', /example/)
    assert.match(validateJwtSecret('change-me') ?? '', /example/)
    assert.match(validateJwtSecret('short-secret') ?? '', /at least/)
    assert.equal(validateJwtSecret('a'.repeat(32)), null)
  })
})

describe('bootstrapEnvContent', () => {
  it('replaces the example JWT_SECRET with the generated secret', () => {
    const example = 'NODE_ENV=development\nJWT_SECRET=change-me-to-a-long-random-string\nPORT=1\n'
    const next = bootstrapEnvContent(example, 'generated-secret')
    assert.match(next, /^JWT_SECRET=generated-secret$/m)
    assert.doesNotMatch(next, /change-me-to-a-long-random-string/)
    assert.match(next, /^NODE_ENV=development$/m)
    assert.match(next, /^PORT=1$/m)
  })
})

describe('runStart failure cleanup', () => {
  it('stops children/postgres and removes runtime.json + orchestrator.pid when health fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-dev-runtime-'))
    const pidPath = join(dir, 'orchestrator.pid')
    const runtimePath = join(dir, 'runtime.json')
    const calls: string[] = []
    let stopCalledWith: SpawnedService[] | undefined
    let proxyStarted = false
    let nextPort = 18000

    const previousJwt = process.env.JWT_SECRET
    const previousDb = process.env.DATABASE_URL
    process.env.JWT_SECRET = 's'.repeat(48)
    process.env.DATABASE_URL = ''

    try {
      const deps: Partial<StartDeps> = {
        ensureWawDir: () => undefined,
        ensureRootEnv: () => ({ created: false, path: join(dir, '.env') }),
        loadEnvFile: () => ({}),
        rootEnvPath: () => join(dir, '.env'),
        pidFilePath: () => pidPath,
        runtimeStatePath: () => runtimePath,
        buildSharedTypes: async () => undefined,
        buildPlanCore: async () => undefined,
        buildLlmCompat: async () => undefined,
        canReachPostgres: async () => false,
        startEmbeddedPostgres: async () => ({
          port: 15432,
          databaseUrl: 'postgresql://u:p@127.0.0.1:15432/agent_workspace?schema=public',
          embedded: true as const,
          stop: async () => {
            calls.push('embedded.stop')
          },
        }),
        pushPrismaSchemas: async () => undefined,
        preferredPostgresPort: () => 15432,
        allocatePort: async () => nextPort++,
        waitForHttp: async () => {
          assert.equal(existsSync(pidPath), true)
          assert.equal(readRuntimeEmbeddedFlag(runtimePath), true)
          throw new Error('health timeout')
        },
        spawnBackendServices: () => {
          calls.push('spawnBackendServices')
          return [fakeService('auth', 101), fakeService('agent', 102), fakeService('gateway', 103)]
        },
        spawnWeb: () => {
          calls.push('spawnWeb')
          return fakeService('web', 104)
        },
        stopChildren: async (services) => {
          calls.push('stopChildren')
          stopCalledWith = services
        },
        startEntryProxy: () => {
          proxyStarted = true
          throw new Error('proxy must not start after health failure')
        },
        registerSignals: () => undefined,
      }

      await assert.rejects(() => runStart(deps), /health timeout/)

      assert.equal(proxyStarted, false)
      assert.equal(stopCalledWith?.length, 4)
      assert.ok(calls.includes('stopChildren'))
      assert.ok(calls.includes('embedded.stop'))
      assert.equal(existsSync(pidPath), false, 'orchestrator.pid must be removed')
      assert.equal(existsSync(runtimePath), false, 'runtime.json must be removed')
    } finally {
      restoreEnv('JWT_SECRET', previousJwt)
      restoreEnv('DATABASE_URL', previousDb)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects the public example JWT_SECRET before building or spawning', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-dev-runtime-jwt-'))
    const previousJwt = process.env.JWT_SECRET
    process.env.JWT_SECRET = 'change-me-to-a-long-random-string'
    let built = false
    try {
      const deps: Partial<StartDeps> = {
        ensureWawDir: () => undefined,
        ensureRootEnv: () => ({ created: false, path: join(dir, '.env') }),
        loadEnvFile: () => ({}),
        rootEnvPath: () => join(dir, '.env'),
        buildSharedTypes: async () => {
          built = true
        },
        registerSignals: () => undefined,
      }
      await assert.rejects(() => runStart(deps), /public example value/)
      assert.equal(built, false)
    } finally {
      restoreEnv('JWT_SECRET', previousJwt)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

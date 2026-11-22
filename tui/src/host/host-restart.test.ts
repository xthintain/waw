import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  RESTART_INTENT_VERSION,
  buildRestartReport,
  claimRestartIntent,
  createHostRestartController,
  hostRestartLogPath,
  lastRestartAgeMs,
  readRestartIntent,
  recordRestartCompleted,
  releaseRestartIntent,
  resumeRestartWake,
  spawnRestartSupervisor,
  writeRestartIntent,
  writeSupervisorSpec,
  type RestartIntent,
  type RestartSupervisorSpec,
} from './host-restart.js'

const dir = (): string => mkdtempSync(join(tmpdir(), 'waw-host-restart-'))

const intent = (over: Partial<RestartIntent> = {}): RestartIntent => ({
  version: RESTART_INTENT_VERSION,
  sessionId: 's1',
  requestId: 'r1',
  port: 5191,
  oldPid: 111,
  oldInstance: '111-1',
  createdAt: 1_000,
  ...over,
})

describe('restart intent file', () => {
  it('round-trips and is claimed exactly once', async () => {
    const configDir = dir()
    await writeRestartIntent(configDir, intent({ reason: 'plugin reload' }))
    expect(await readRestartIntent(configDir)).toMatchObject({
      sessionId: 's1',
      reason: 'plugin reload',
    })

    const first = await claimRestartIntent(configDir)
    expect(first).toEqual({ status: 'claimed', intent: intent({ reason: 'plugin reload' }) })
    // The intent is gone from its original path, so a second host cannot wake twice.
    expect(await claimRestartIntent(configDir)).toEqual({ status: 'none' })
    expect(await readRestartIntent(configDir)).toBeNull()
  })

  it('gives an intent back when the claim was not ours', async () => {
    const configDir = dir()
    await writeRestartIntent(configDir, intent())
    const claim = await claimRestartIntent(configDir)
    if (claim.status !== 'claimed') throw new Error('not claimed')
    await releaseRestartIntent(configDir, claim.intent)
    expect(await readRestartIntent(configDir)).toEqual(intent())
  })

  it('discards a malformed intent instead of blocking every later restart', async () => {
    const configDir = dir()
    await writeRestartIntent(configDir, intent())
    const path = join(configDir, 'host-restart.json')
    await writeFile(path, '{"version":1,"sessionId":')
    expect(await claimRestartIntent(configDir)).toEqual({ status: 'unreadable' })
    expect(await readRestartIntent(configDir)).toBeNull()
  })
})

describe('restart cooldown', () => {
  it('is infinite before the first completed restart', async () => {
    expect(await lastRestartAgeMs(dir())).toBe(Number.POSITIVE_INFINITY)
  })

  it('reports the age of the last completed restart', async () => {
    const configDir = dir()
    await recordRestartCompleted(configDir, 5_000)
    expect(await lastRestartAgeMs(configDir, 5_001)).toBe(1)
    expect(await lastRestartAgeMs(configDir, 4_000)).toBe(0)
  })
})

describe('supervisor spec', () => {
  it('is written whole, so the detached process needs nothing from this one', async () => {
    const configDir = dir()
    const spec: RestartSupervisorSpec = {
      oldPid: 42,
      port: 5299,
      execPath: '/usr/bin/node',
      execArgv: ['--enable-source-maps'],
      entry: '/srv/tui/dist/host/http-host-entry.js',
      cwd: '/srv/tui',
      env: { WAW_TUI_HOST_PORT: '5299' },
    }
    const file = await writeSupervisorSpec(configDir, spec)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(spec)
  })
})

async function until(check: () => boolean, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return true
    await new Promise((done) => setTimeout(done, 50))
  }
  return check()
}

function listenOnFreePort(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve({ server, port: typeof address === 'object' && address ? address.port : 0 })
    })
  })
}

describe('the detached supervisor', () => {
  /**
   * The old host usually outlives its exit as an unreaped zombie under the
   * desktop shell, and a zombie still answers `kill(pid, 0)` — which made the
   * supervisor wait out its whole budget and exit without starting anything.
   */
  it('starts the replacement once the old process is gone', async () => {
    const configDir = dir()
    const marker = join(configDir, 'spawned.txt')
    const entry = join(configDir, 'entry.cjs')
    await writeFile(entry, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'up')\n`)
    const { server, port } = await listenOnFreePort()
    await new Promise<void>((done) => server.close(() => done()))

    const spec: RestartSupervisorSpec = {
      oldPid: 2 ** 22 - 1, // nothing can hold this pid
      port,
      execPath: process.execPath,
      execArgv: [],
      entry,
      cwd: configDir,
      env: { ...process.env },
    }
    const specFile = await writeSupervisorSpec(configDir, spec)
    expect(await spawnRestartSupervisor(specFile, hostRestartLogPath(configDir))).toBe(true)
    expect(await until(() => existsSync(marker))).toBe(true)
  })

  it('says why it gave up instead of exiting silently', async () => {
    const configDir = dir()
    const { server, port } = await listenOnFreePort()
    try {
      const spec: RestartSupervisorSpec = {
        oldPid: 2 ** 22 - 1,
        port,
        execPath: process.execPath,
        execArgv: [],
        entry: join(configDir, 'never.cjs'),
        cwd: configDir,
        env: { ...process.env },
        deadlineMs: 400,
      }
      const specFile = await writeSupervisorSpec(configDir, spec)
      expect(await spawnRestartSupervisor(specFile, hostRestartLogPath(configDir))).toBe(true)
      const logPath = hostRestartLogPath(configDir)
      expect(await until(() => readFileSync(logPath, 'utf8').includes('still held'))).toBe(true)
    } finally {
      await new Promise<void>((done) => server.close(() => done()))
    }
  })
})

function controller(
  configDir: string,
  over: Partial<Parameters<typeof createHostRestartController>[0]> = {},
) {
  const shutdown = vi.fn()
  const port = createHostRestartController({
    configDir,
    port: 5191,
    instance: '111-1',
    pid: 111,
    entry: '/srv/tui/dist/host/http-host-entry.js',
    now: () => 10_000,
    shutdown,
    sleep: async () => undefined,
    schedule: (fn) => fn(),
    spawnSupervisor: async () => true,
    ...over,
  })
  return { port, shutdown }
}

describe('host::restart controller', () => {
  it('refuses when the host cannot locate its own entry', async () => {
    const configDir = dir()
    const { port, shutdown } = controller(configDir, { entry: '' })
    const out = await port.restart({ sessionId: 's1', requestId: 'r1' })
    expect(out.ok).toBe(false)
    if (out.ok) throw new Error('expected refusal')
    expect(out.reason).toContain('入口')
    expect(shutdown).not.toHaveBeenCalled()
  })

  it('refuses inside the cooldown window', async () => {
    const configDir = dir()
    await recordRestartCompleted(configDir, 10_000 - 5_000)
    const { port, shutdown } = controller(configDir)
    const out = await port.restart({ sessionId: 's1', requestId: 'r1' })
    if (out.ok) throw new Error('expected refusal')
    expect(out.reason).toContain('刚重启过')
    expect(shutdown).not.toHaveBeenCalled()
    expect(await readRestartIntent(configDir)).toBeNull()
  })

  it('refuses while another conversation is running', async () => {
    const configDir = dir()
    const { port, shutdown } = controller(configDir, {
      liveRuns: async () => [{ sessionId: 'other' }],
    })
    const out = await port.restart({ sessionId: 's1', requestId: 'r1' })
    if (out.ok) throw new Error('expected refusal')
    expect(out.reason).toContain('1 个会话')
    expect(shutdown).not.toHaveBeenCalled()
  })

  it('refuses while background tasks are running', async () => {
    const configDir = dir()
    const { port, shutdown } = controller(configDir, {
      runningTasks: () => ['pnpm build'],
    })
    const out = await port.restart({ sessionId: 's1', requestId: 'r1' })
    if (out.ok) throw new Error('expected refusal')
    expect(out.reason).toContain('pnpm build')
    expect(shutdown).not.toHaveBeenCalled()
  })

  it('writes the intent, arms the supervisor and schedules the exit', async () => {
    const configDir = dir()
    const spawnSupervisor = vi.fn(async (_specFile: string, _logPath: string) => true)
    const { port, shutdown } = controller(configDir, { spawnSupervisor })
    const out = await port.restart({
      sessionId: 's1',
      requestId: 'r1',
      reason: 'reload plugins',
    })
    if (out.ok) throw new Error('expected the post-exit fallback')
    // The process was told to stop; reaching the return means it did not.
    expect(out.reason).toContain('未在预期时间内退出')
    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(spawnSupervisor).toHaveBeenCalledTimes(1)
    const specFile = spawnSupervisor.mock.calls[0]![0] as string
    const spec = JSON.parse(readFileSync(specFile, 'utf8')) as RestartSupervisorSpec
    expect(spec.entry).toContain('http-host-entry.js')
    expect(spec.oldPid).toBe(111)
    expect(spec.port).toBe(5191)
    // The cancelled restart leaves no intent behind for the next boot to claim.
    expect(await readRestartIntent(configDir)).toBeNull()
  })

  it('clears the intent when the supervisor cannot start', async () => {
    const configDir = dir()
    const { port, shutdown } = controller(configDir, {
      spawnSupervisor: async () => false,
    })
    const out = await port.restart({ sessionId: 's1', requestId: 'r1' })
    if (out.ok) throw new Error('expected refusal')
    expect(out.reason).toContain('监督进程')
    expect(shutdown).not.toHaveBeenCalled()
    expect(await readRestartIntent(configDir)).toBeNull()
  })

  it('does not restart for a second request while one is pending', async () => {
    const configDir = dir()
    const { port } = controller(configDir)
    await writeRestartIntent(configDir, intent())
    const out = await port.restart({ sessionId: 's1', requestId: 'r2' })
    if (out.ok) throw new Error('expected refusal')
    expect(out.reason).toContain('待处理')
  })
})

describe('resumeRestartWake', () => {
  const wake = (configDir: string, over: Partial<Parameters<typeof resumeRestartWake>[0]> = {}) =>
    resumeRestartWake({
      configDir,
      port: 5191,
      instance: '222-2',
      pid: 222,
      now: () => 5_000,
      log: () => undefined,
      describe: (claimed, elapsedMs) => `report ${claimed.sessionId} ${elapsedMs}`,
      wakeAfterRestart: async () => 'started',
      ...over,
    })

  it('wakes the conversation and records the cooldown', async () => {
    const configDir = dir()
    await writeRestartIntent(configDir, intent({ createdAt: 3_500 }))
    const seen: Array<{
      sessionId: string
      result: string
      elapsedMs: number
      instance: string
    }> = []
    const resumed = await wake(configDir, {
      wakeAfterRestart: async (input) => {
        seen.push(input)
        return 'started'
      },
    })
    expect(resumed).toBe(true)
    expect(seen).toEqual([
      { sessionId: 's1', result: 'report s1 1500', elapsedMs: 1_500, instance: '222-2' },
    ])
    expect(await readRestartIntent(configDir)).toBeNull()
    expect(await lastRestartAgeMs(configDir, 5_000)).toBe(0)
  })

  it('leaves an intent for another host on the same config directory', async () => {
    const configDir = dir()
    await writeRestartIntent(configDir, intent({ port: 5299 }))
    const wakeAfterRestart = vi.fn(async () => 'started' as const)
    expect(await wake(configDir, { wakeAfterRestart })).toBe(false)
    expect(wakeAfterRestart).not.toHaveBeenCalled()
    expect(await readRestartIntent(configDir)).toEqual(intent({ port: 5299 }))
  })

  it('drops an intent too old to belong to this boot', async () => {
    const configDir = dir()
    await writeRestartIntent(configDir, intent({ createdAt: 0 }))
    const wakeAfterRestart = vi.fn(async () => 'started' as const)
    expect(await wake(configDir, { now: () => 11 * 60_000, wakeAfterRestart })).toBe(false)
    expect(wakeAfterRestart).not.toHaveBeenCalled()
    expect(await lastRestartAgeMs(configDir, 11 * 60_000)).toBe(Number.POSITIVE_INFINITY)
  })

  it('clears a claimed intent even when the wake fails', async () => {
    const configDir = dir()
    await writeRestartIntent(configDir, intent({ createdAt: 4_999 }))
    const resumed = await wake(configDir, {
      wakeAfterRestart: async () => {
        throw new Error('broken conversation')
      },
    })
    expect(resumed).toBe(false)
    expect(await claimRestartIntent(configDir)).toEqual({ status: 'none' })
  })

  it('does nothing without an intent', async () => {
    expect(await wake(dir())).toBe(false)
  })
})

describe('buildRestartReport', () => {
  it('names what reloaded, what failed and why the restart happened', () => {
    const report = buildRestartReport({
      intent: intent({ reason: 'reload plugins' }),
      instance: '222-2',
      pid: 222,
      elapsedMs: 4_200,
      pluginFiles: [
        { name: 'a', state: 'loaded' },
        { name: 'b', state: 'disabled' },
        { name: 'c', state: 'failed', reason: 'boom' },
      ],
      servers: [
        { name: 'mcp-a', state: 'active', enabled: true },
        { name: 'mcp-b', state: 'error', enabled: true },
      ],
      toolCount: 57,
    })
    expect(report).toContain('222-2')
    expect(report).toContain('pid 222')
    expect(report).toContain('4.2s')
    expect(report).toContain('已加载 1，停用 1，失败 1')
    expect(report).toContain('在线 1')
    expect(report).toContain('57')
    expect(report).toContain('reload plugins')
    expect(report).toContain('c（boom）')
    expect(report).toContain('mcp-b')
  })

  it('stays short when everything loaded', () => {
    const report = buildRestartReport({
      intent: intent(),
      instance: 'i',
      pid: 1,
      elapsedMs: 1_000,
      pluginFiles: [{ name: 'a', state: 'loaded' }],
      servers: [],
      toolCount: 3,
    })
    expect(report.split('\n')).toHaveLength(2)
  })
})

import { execFile } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { killProcessTree, systemdEnvArgs } from '../src/workflow/worker/spawn-workflow-worker'

describe('systemdEnvArgs', () => {
  it('forwards every variable by name and never leaks its value into argv', () => {
    const args = systemdEnvArgs({
      JWT_SECRET: 'super-secret-value',
      DATABASE_URL: 'postgres://user:pass@localhost/db',
      'SENTRY-TRACE': 'not-a-valid-name',
      PATH: '/usr/bin',
    })
    expect(args).toEqual(['--setenv=JWT_SECRET', '--setenv=DATABASE_URL', '--setenv=PATH'])
    expect(args.join(' ')).not.toContain('super-secret-value')
    expect(args.join(' ')).not.toContain('postgres://')
  })

  it('is empty for an empty environment', () => {
    expect(systemdEnvArgs({})).toEqual([])
  })
})

type ExecCall = { file: string; args: readonly string[]; options: Record<string, unknown> }

function fakeChild(pid: number | undefined) {
  return { pid, kill: vi.fn(() => true) }
}

function fakeExec(error: Error | null): { calls: ExecCall[]; exec: typeof execFile } {
  const calls: ExecCall[] = []
  const exec = ((
    file: string,
    args: readonly string[],
    options: Record<string, unknown>,
    callback: (err: Error | null) => void,
  ) => {
    calls.push({ file, args, options })
    callback(error)
  }) as unknown as typeof execFile
  return { calls, exec }
}

describe('killProcessTree', () => {
  it('win32 先 taskkill /T /F（windowsHide），成功时不再 child.kill', () => {
    const child = fakeChild(4321)
    const { calls, exec } = fakeExec(null)
    killProcessTree(child, { platform: 'win32', exec, forceKillDelayMs: 60_000 })
    expect(calls).toEqual([
      {
        file: 'taskkill.exe',
        args: ['/PID', '4321', '/T', '/F'],
        options: { windowsHide: true },
      },
    ])
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('win32 taskkill 失败时兜底 child.kill', () => {
    const child = fakeChild(77)
    const { exec } = fakeExec(new Error('access denied'))
    killProcessTree(child, { platform: 'win32', exec, forceKillDelayMs: 60_000 })
    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it('非 win32 走 SIGTERM，不调用 taskkill', async () => {
    const child = fakeChild(9)
    const { calls, exec } = fakeExec(null)
    killProcessTree(child, { platform: 'linux', exec, forceKillDelayMs: 5 })
    expect(calls).toHaveLength(0)
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    // 保留原有超时强杀语义：延迟后补 SIGKILL
    await new Promise((r) => setTimeout(r, 30))
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  })
})

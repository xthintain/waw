// runShell win32 pwsh 原生执行测试（真实执行：EncodedCommand/树杀/截断/env 注入）。
// 移植自 agent-service@8cce5c34 test/run-shell-win32.test.ts（fork）。
import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runShell } from '../src/agent/run-shell.js'

const isWin = process.platform === 'win32'

// 捕获 run-shell 的 spawn 调用（代理到真实 spawn，命令真实执行；vi.mock 提升，须用 vi.hoisted）
const { spawnCalls } = vi.hoisted(() => ({
  spawnCalls: [] as Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>,
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn: ((command: string, args: readonly string[], options: Record<string, unknown>) => {
      spawnCalls.push({ command, args, options })
      return actual.spawn(command, args, options)
    }) as typeof spawn,
  }
})

describe.skipIf(!isWin)('runShell win32 pwsh 原生', () => {
  afterEach(() => {
    spawnCalls.length = 0
  })

  it('spawn 形状：pwsh.exe + -EncodedCommand(UTF-16LE) + windowsHide，无 shell/detached', async () => {
    const r = await runShell({ command: 'echo win32-shape', timeoutMs: 5000 })
    expect(r.exitCode).toBe(0)
    expect(r.stdout.trim()).toBe('win32-shape')

    const call = spawnCalls.find((c) => c.command === 'pwsh.exe')
    expect(call).toBeDefined()
    const idx = call!.args.indexOf('-EncodedCommand')
    expect(idx).toBeGreaterThan(-1)
    // 校验 wrapper 三件套
    const script = Buffer.from(call!.args[idx + 1] as string, 'base64').toString('utf16le')
    expect(script).toContain('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8')
    expect(script).toContain("$ErrorActionPreference = 'Stop'")
    expect(script.trimEnd().endsWith('exit $LASTEXITCODE')).toBe(true)
    expect(script).toContain('echo win32-shape')
    // 无窗口/无 shell 拼接/无 detached（实测 detached 会丢 pwsh 管道输出）
    expect(call!.options.windowsHide).toBe(true)
    expect(call!.options.shell).toBeUndefined()
    expect(call!.options.detached).toBeUndefined()
  })

  it('WAW_SHELL_EXECUTABLE=cmd 时走 cmd 兜底（仍无窗口）', async () => {
    const r = await runShell({
      command: 'echo hello-cmd',
      timeoutMs: 5000,
      env: { WAW_SHELL_EXECUTABLE: 'cmd' },
    })
    expect(r.exitCode).toBe(0)
    expect(r.stdout.trim()).toBe('hello-cmd')

    const call = spawnCalls.find((c) => c.command.toLowerCase().endsWith('cmd.exe'))
    expect(call).toBeDefined()
    expect(call!.options.windowsHide).toBe(true)
  })

  it('超时：长驻命令快速 timedOut（树杀生效，不挂 30s）', async () => {
    const t0 = Date.now()
    const r = await runShell({ command: 'ping.exe -n 600 127.0.0.1', timeoutMs: 2000 })
    expect(r.timedOut).toBe(true)
    expect(Date.now() - t0).toBeLessThan(5000)
  }, 15_000)

  it('env 覆盖注入子进程', async () => {
    const r = await runShell({
      command: '$env:WAW_RUNSHELL_PROBE',
      timeoutMs: 5000,
      env: { WAW_RUNSHELL_PROBE: 'probe-ok' },
    })
    expect(r.stdout.trim()).toBe('probe-ok')
  })

  it('输出截断', async () => {
    const r = await runShell({
      command: '1..2000 | ForEach-Object { "x" * 200 }',
      timeoutMs: 5000,
      maxOutputBytes: 4096,
    })
    expect(r.truncated).toBe(true)
    expect(r.stdout.length).toBeLessThanOrEqual(4096 + 10)
  })
})

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runShell } from '../src/shared/run-shell'
import { pickWindowsShell, probeOnPath } from '../src/shared/windows-shell'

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

  it('spawn 形状：本机 PowerShell + -EncodedCommand(UTF-16LE) + windowsHide，无 shell/detached', async () => {
    const r = await runShell({ command: 'echo win32-shape', timeoutMs: 5000 })
    expect(r.exitCode).toBe(0)
    expect(r.stdout.trim()).toBe('win32-shape')

    // pwsh 7 优先，没有时回退内置 5.1 —— 两者共用同一个 spawn 形状。
    const call = spawnCalls.find((c) => /(pwsh|powershell)\.exe$/i.test(c.command))
    expect(call).toBeDefined()
    const idx = call!.args.indexOf('-EncodedCommand')
    expect(idx).toBeGreaterThan(-1)
    // 默认分支就是本机实际解析出来的那个 PowerShell（pwsh 缺失时是内置 5.1）。
    const expected = pickWindowsShell(process.env, (exe) => probeOnPath(exe, process.env))
    expect(call!.command).toBe(expected)
    // 校验 wrapper 四件套
    const script = Buffer.from(call!.args[idx + 1] as string, 'base64').toString('utf16le')
    expect(script).toContain('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8')
    expect(script).toContain("$ErrorActionPreference = 'Stop'")
    expect(script).toContain("$ProgressPreference = 'SilentlyContinue'")
    expect(script.trimEnd().endsWith('exit $LASTEXITCODE')).toBe(true)
    expect(script).toContain('echo win32-shape')
    // 无窗口/无 shell 拼接/无 detached（实测 detached 会丢 pwsh 管道输出）
    expect(call!.options.windowsHide).toBe(true)
    expect(call!.options.shell).toBeUndefined()
    expect(call!.options.detached).toBeUndefined()
  })

  it('内置 PowerShell 5.1 跑同一套包裹：-EncodedCommand 与 UTF-8 输出都成立', async () => {
    const exe = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    if (!existsSync(exe)) return
    // 中文走一遍，证明 5.1 下 [Console]::OutputEncoding=UTF8 真的把管道输出转成了 UTF-8。
    const r = await runShell({
      command: 'echo 中文-ps51',
      timeoutMs: 10_000,
      env: { WAW_SHELL_EXECUTABLE: exe },
    })
    expect(r.exitCode).toBe(0)
    expect(r.stdout.trim()).toBe('中文-ps51')
    // 5.1 会把「Preparing modules for first use」进度写成 CLIXML 打上 stderr；
    // $ProgressPreference 必须把它压掉，否则成功命令也被模型读成有错误输出。
    expect(r.stderr).toBe('')
    expect(spawnCalls.some((c) => c.command === exe)).toBe(true)
  }, 15_000)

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
    // 命令串原样交给 cmd：再让 libuv 转义一遍会把 `"C:\a b\x"` 变成 `\"…\"`。
    expect(call!.options.windowsVerbatimArguments).toBe(true)
  })

  it('cmd 兜底：带空格的引号路径原样交给 cmd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw cmd quoting-'))
    const file = join(dir, 'hello world.txt')
    try {
      writeFileSync(file, 'quoted-ok\n')
      const r = await runShell({
        command: `type "${file}"`,
        timeoutMs: 5000,
        env: { WAW_SHELL_EXECUTABLE: 'cmd' },
      })
      expect(r.exitCode).toBe(0)
      expect(r.stdout).toContain('quoted-ok')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('cmd 兜底：命令以引号路径开头时不丢它自己的引号', async () => {
    // cmd 的 /s 规则剥掉命令串的首尾引号：命令本身是 `"<exe>" -e …` 时，没有外层补的那对
    // 就会被剥掉自己的引号，只剩 `C:\Program` 去执行。
    const r = await runShell({
      command: `"${process.execPath}" -e "console.log('quoted-exe-ok')"`,
      timeoutMs: 10_000,
      env: { WAW_SHELL_EXECUTABLE: 'cmd' },
    })
    expect(r.exitCode).toBe(0)
    expect(r.stdout).toContain('quoted-exe-ok')
  }, 15_000)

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

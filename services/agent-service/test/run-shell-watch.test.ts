import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isWatchCommand, runShell } from '../src/shared/run-shell'

describe('isWatchCommand', () => {
  it('识别 tail -f 长驻命令', () => {
    expect(isWatchCommand('tail -f /tmp/x.log')).toBe(true)
    expect(isWatchCommand('tail --follow /tmp/x.log')).toBe(true)
  })
  it('识别 dev server / sleep / watch', () => {
    expect(isWatchCommand('npm run dev')).toBe(true)
    expect(isWatchCommand('pnpm dev')).toBe(true)
    expect(isWatchCommand('sleep 100')).toBe(true)
    expect(isWatchCommand('nest start --watch')).toBe(true)
  })
  it('普通命令不误判', () => {
    expect(isWatchCommand('ls -la')).toBe(false)
    expect(isWatchCommand('echo hello')).toBe(false)
    expect(isWatchCommand('git status')).toBe(false)
  })
})

describe('runShell watch timeout', () => {
  it('长驻命令在短超时内返回 timedOut，不阻塞到 30s', async () => {
    const t0 = Date.now()
    // 不传 timeoutMs → watch 检测触发短超时（5s），而非默认 30s。
    // POSIX 对存在的文件 tail -f；Windows 用 pwsh 的 sleep 别名（→ Start-Sleep）——
    // tail.exe 只在 Git Bash 的 PATH 上，从 PowerShell 启动的测试里解析不到，会立刻退出。
    let command: string
    if (process.platform === 'win32') {
      command = 'sleep 60'
    } else {
      const logPath = join(tmpdir(), 'watch-test.log')
      writeFileSync(logPath, 'x')
      command = `tail -f '${logPath}'`
    }
    const r = await runShell({ command })
    const elapsed = Date.now() - t0
    expect(r.timedOut).toBe(true)
    expect(elapsed).toBeLessThan(10000)
  }, 15_000)
})

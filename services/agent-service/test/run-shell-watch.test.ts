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
  it('tail -f 在短超时内返回 timedOut，不阻塞到 30s', async () => {
    const t0 = Date.now()
    // 不传 timeoutMs → watch 检测触发短超时（5s），而非默认 30s
    // 对一个存在的文件做 tail -f（持续阻塞），验证短超时终止（/tmp 在 Windows 不存在，用 os.tmpdir）
    const logPath = join(tmpdir(), 'watch-test.log')
    writeFileSync(logPath, 'x')
    const r = await runShell({ command: `tail -f '${logPath}'` })
    const elapsed = Date.now() - t0
    expect(r.timedOut).toBe(true)
    expect(elapsed).toBeLessThan(10000)
  }, 15_000)
})

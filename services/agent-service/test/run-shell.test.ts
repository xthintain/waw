import { describe, expect, it } from 'vitest'
import { runShell, shellQuote } from '../src/shared/run-shell'

describe('runShell', () => {
  it('执行 echo', async () => {
    const r = await runShell({ command: 'echo hello-waw', timeoutMs: 5000 })
    expect(r.stdout.trim()).toBe('hello-waw')
    expect(r.exitCode).toBe(0)
    expect(r.timedOut).toBe(false)
  })

  it('非零退出码', async () => {
    const r = await runShell({ command: 'exit 3', timeoutMs: 5000 })
    expect(r.exitCode).toBe(3)
  })

  it('shellQuote 转义单引号（按平台语义）', () => {
    // pwsh 单引号内 `'` → `''`；POSIX 保持 `'` → `'\''`
    if (process.platform === 'win32') {
      expect(shellQuote(`a'b`)).toBe(`'a''b'`)
    } else {
      expect(shellQuote(`a'b`)).toBe(`'a'\\''b'`)
    }
    expect(shellQuote('https://example.com?q=1')).toBe(`'https://example.com?q=1'`)
  })
})

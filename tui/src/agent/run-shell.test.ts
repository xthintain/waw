import { describe, expect, it } from 'vitest'
import { runShell, isWatchCommand, shellQuote } from './run-shell.js'

describe('runShell', () => {
  it('executes a command and returns stdout', async () => {
    const cmd = process.platform === 'win32' ? 'Write-Output hi' : 'echo hi'
    const r = await runShell({ command: cmd, timeoutMs: 10_000 })
    expect(r.stdout).toContain('hi')
    expect(r.exitCode).toBe(0)
    expect(r.timedOut).toBe(false)
  }, 15_000)

  it('reports a non-zero exit code', async () => {
    const r = await runShell({ command: 'exit 3', timeoutMs: 10_000 })
    expect(r.exitCode).toBe(3)
  }, 15_000)

  it('truncates oversized output and flags it', async () => {
    const cmd = process.platform === 'win32' ? '"x" * 500' : 'printf "%0500d" 0'
    const r = await runShell({ command: cmd, timeoutMs: 10_000, maxOutputBytes: 100 })
    expect(r.truncated).toBe(true)
    expect(r.stdout.length).toBeLessThanOrEqual(100)
  }, 15_000)
})

describe('isWatchCommand', () => {
  it('detects long-running commands', () => {
    expect(isWatchCommand('tail -f app.log')).toBe(true)
    expect(isWatchCommand('npm run dev')).toBe(true)
    expect(isWatchCommand('ls -la')).toBe(false)
  })
})

describe('shellQuote', () => {
  it('quotes for pwsh on win, POSIX elsewhere', () => {
    const q = shellQuote("a'b")
    if (process.platform === 'win32') expect(q).toBe(`'a''b'`)
    else expect(q).toBe(`'a'\\''b'`)
  })
})

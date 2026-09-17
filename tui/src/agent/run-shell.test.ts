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

  it.runIf(process.platform === 'win32')(
    'hands back a failing command’s error as readable text',
    async () => {
      // The whole point: a user (and the model) must be able to READ what went
      // wrong. Raw, this arrives as a `#< CLIXML` document full of `_x001B_[31;1m`.
      const r = await runShell({
        command: 'Get-ChildItem /definitely/not/here/xyz',
        timeoutMs: 15_000,
      })
      expect(r.exitCode).not.toBe(0)
      expect(r.stderr).not.toContain('CLIXML')
      expect(r.stderr).not.toContain('_x001B_')
      expect(r.stderr).not.toContain('<S S=')
      expect(r.stderr).toContain('Get-ChildItem')
      // The line that says WHAT is wrong, which the wire form buries.
      expect(r.stderr).toMatch(/definitely/)
      expect(r.stderr.split('\n').length).toBeGreaterThan(1)
    },
    20_000,
  )

  it.runIf(process.platform === 'win32')(
    'keeps the END of a long error stream, where the reason actually is',
    async () => {
      // Head-only truncation dropped the conclusion. Here the reason is the LAST
      // line of a stream that is itself over budget — the case that matters.
      //
      // Written straight to stderr on purpose: the prelude sets
      // `$ErrorActionPreference = 'Stop'`, so a loop of `Write-Error` would abort
      // at the first one (fail-fast, by design) and never reach the final line.
      const r = await runShell({
        command:
          '1..400 | ForEach-Object { [Console]::Error.WriteLine("noise $_") }; [Console]::Error.WriteLine("THE ACTUAL REASON")',
        timeoutMs: 20_000,
        maxOutputBytes: 300,
      })
      expect(r.truncated).toBe(true)
      expect(r.stderr).toContain('THE ACTUAL REASON')
      expect(r.stderr).toMatch(/truncated/i)
    },
    25_000,
  )

  it.runIf(process.platform === 'win32')(
    'aborts at the first failing cmdlet, and says so',
    async () => {
      // Documented behaviour, pinned so it is not mistaken for a lost error: with
      // `Stop`, the statements AFTER a failure never run — and the failure itself
      // is what the user gets to see, with a non-zero exit.
      const r = await runShell({
        command: 'Get-ChildItem /definitely/not/here/xyz; Write-Output "SHOULD NOT RUN"',
        timeoutMs: 15_000,
      })
      expect(r.exitCode).not.toBe(0)
      expect(r.stdout).not.toContain('SHOULD NOT RUN')
      expect(r.stderr).toMatch(/definitely/)
    },
    20_000,
  )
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

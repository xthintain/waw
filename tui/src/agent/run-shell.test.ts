import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  runShell,
  isWatchCommand,
  isBackgroundShellCommand,
  shellQuote,
  curlBinary,
} from './run-shell.js'
import { shellTarget } from './shell-target.js'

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
    'passes a cmd.exe command verbatim, so a quoted path with spaces survives',
    async () => {
      // Without windowsVerbatimArguments, libuv re-quotes and backslash-escapes
      // the whole command string, which cmd.exe then fails to parse. The bug was
      // most visible on a path containing a space.
      const dir = await mkdtemp(join(tmpdir(), 'waw cmd space-'))
      try {
        const file = join(dir, 'hello world.txt')
        await writeFile(file, 'verbatim-ok', 'utf8')
        const r = await runShell({
          command: `type "${file}"`,
          shell: shellTarget('cmd', 'win32'),
          timeoutMs: 10_000,
        })
        expect(r.exitCode).toBe(0)
        expect(r.stdout).toContain('verbatim-ok')
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    15_000,
  )

  it.runIf(process.platform === 'win32')(
    'keeps the quotes of a command whose first token is a quoted executable',
    async () => {
      // cmd /S strips the first and last quote of the command string. A command that
      // already starts with `"<exe>"` therefore loses its own quotes and only
      // `C:\Program` runs — the outer pair added for cmd is what /S strips instead.
      const r = await runShell({
        command: `"${process.execPath}" -e "console.log('quoted-exe-ok')"`,
        shell: shellTarget('cmd', 'win32'),
        timeoutMs: 10_000,
      })
      expect(r.exitCode).toBe(0)
      expect(r.stdout).toContain('quoted-exe-ok')
    },
    15_000,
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

describe('the POSIX shell is actually selectable', () => {
  // The bug this pins: `spawn(cmd, {shell: true})` delegates to /bin/sh, so
  // WAW_SHELL_EXECUTABLE — and the /config panel's shell row — changed nothing on
  // Linux. The switch existed, the panel drew it, and the command ran under `sh`.
  it.runIf(process.platform !== 'win32')(
    'runs under the shell named, not under /bin/sh',
    async () => {
      // `$0` is the shell that actually ran the command, so this asserts the spawn
      // rather than the intent.
      for (const [name, bin] of [
        ['bash', 'bash'],
        ['sh', 'sh'],
      ] as const) {
        const r = await runShell({
          command: 'echo "ran=$0"',
          timeoutMs: 10_000,
          shell: { name, executable: bin, argv: ['-c'], flavor: 'posix' },
        })
        expect(r.stdout.trim(), `ran under ${name}`).toBe(`ran=${bin}`)
      }
    },
    15_000,
  )

  it.runIf(process.platform !== 'win32')(
    'kills the whole process tree on timeout, so an orphan cannot hang the call',
    async () => {
      // A background child that outlives the shell holds the stdout pipe, and `close`
      // then never fires — the promise would hang forever rather than report a
      // timeout. Killing the process GROUP (the negative pid) is what prevents it.
      const started = Date.now()
      const r = await runShell({
        command: 'sleep 30 & echo spawned; wait',
        timeoutMs: 700,
      })
      expect(r.timedOut).toBe(true)
      expect(r.stdout).toContain('spawned')
      // Settled promptly at the timeout instead of hanging on the stray child.
      expect(Date.now() - started).toBeLessThan(5_000)
    },
    15_000,
  )

  it.runIf(process.platform !== 'win32')(
    'interrupt kills the foreground command and leaves a background job',
    async () => {
      const ac = new AbortController()
      const pending = runShell({
        command: 'sleep 40 >/dev/null 2>&1 & echo $!; sleep 40',
        signal: ac.signal,
        timeoutMs: 20_000,
      })
      setTimeout(() => ac.abort(), 200)
      const started = Date.now()
      const r = await pending
      expect(Date.now() - started).toBeLessThan(4_000)
      expect(r.timedOut).toBe(true)
      const pid = Number(r.stdout.trim().split(/\s+/)[0])
      expect(pid).toBeGreaterThan(1)
      let alive = true
      try {
        process.kill(pid, 0)
      } catch {
        alive = false
      }
      expect(alive).toBe(true)
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    },
    15_000,
  )
})

describe('isBackgroundShellCommand', () => {
  it('treats a trailing job-control ampersand as a background tool', () => {
    expect(isBackgroundShellCommand('sleep 30 &')).toBe(true)
    expect(isBackgroundShellCommand('sleep 30 >/dev/null 2>&1 &')).toBe(true)
    expect(isBackgroundShellCommand('echo a && echo b')).toBe(false)
    expect(isBackgroundShellCommand('sleep 30 & echo started')).toBe(false)
    expect(isBackgroundShellCommand('sleep 30 & echo spawned; wait')).toBe(false)
  })
})

describe('isWatchCommand', () => {
  it('detects long-running commands', () => {
    expect(isWatchCommand('tail -f app.log')).toBe(true)
    expect(isWatchCommand('npm run dev')).toBe(true)
    expect(isWatchCommand('ls -la')).toBe(false)
  })

  it('knows each shell family’s own way of following something', () => {
    // `tail -f` means nothing to pwsh, and `Get-Content -Wait` means nothing to sh —
    // a list that only knows one family hangs the other for the full 30s.
    expect(isWatchCommand('Get-Content app.log -Wait', 'pwsh')).toBe(true)
    expect(isWatchCommand('tail -f app.log', 'posix')).toBe(true)
    expect(isWatchCommand('Get-Content app.log -Wait', 'posix')).toBe(false)
    expect(isWatchCommand('ls -la', 'pwsh')).toBe(false)
  })
})

describe('shellQuote', () => {
  it('quotes for pwsh on win, POSIX elsewhere', () => {
    const q = shellQuote("a'b")
    if (process.platform === 'win32') expect(q).toBe(`'a''b'`)
    else expect(q).toBe(`'a'\\''b'`)
  })

  it('quotes by the target flavor, not by the host', () => {
    // Same host, two answers: the escape is decided by the shell that will read it.
    expect(shellQuote("a'b", 'pwsh')).toBe(`'a''b'`)
    expect(shellQuote("a'b", 'posix')).toBe(`'a'\\''b'`)
  })

  it('emits Unicode smart quotes as character expressions in pwsh', () => {
    expect(shellQuote('‘', 'pwsh')).toBe('([char]0x2018)')
    expect(shellQuote('a’b', 'pwsh')).toBe("('a' + [char]0x2019 + 'b')")
    expect(shellQuote('a‚b', 'pwsh')).toBe("('a' + [char]0x201A + 'b')")
    expect(shellQuote('a‛b', 'pwsh')).toBe("('a' + [char]0x201B + 'b')")
    expect(shellQuote('a“b', 'pwsh')).toBe("('a' + [char]0x201C + 'b')")
    expect(shellQuote('a”b', 'pwsh')).toBe("('a' + [char]0x201D + 'b')")
    expect(shellQuote('a„b', 'pwsh')).toBe("('a' + [char]0x201E + 'b')")
    expect(shellQuote('a‟b', 'pwsh')).toBe("('a' + [char]0x201F + 'b')")
    expect(shellQuote("a'’b", 'pwsh')).toBe("('a''' + [char]0x2019 + 'b')")
  })

  it.runIf(process.platform === 'win32')(
    'pwsh treats a smart-quote payload as a literal value, never as a command',
    async () => {
      const payload = '‘; echo PWNED'
      const quoted = shellQuote(payload, 'pwsh')
      const r = await runShell({
        command: `Write-Output ${quoted}`,
        timeoutMs: 15_000,
      })
      expect(r.exitCode).toBe(0)
      expect(r.stdout).toContain(payload)
      expect(r.stdout.split(/\r?\n/).map((line) => line.trim())).not.toContain('PWNED')
    },
    20_000,
  )
})

describe('curlBinary', () => {
  it('names curl.exe on Windows, where a bare curl is the Invoke-WebRequest alias', () => {
    expect(curlBinary('win32')).toBe('curl.exe')
    expect(curlBinary('linux')).toBe('curl')
    expect(curlBinary('darwin')).toBe('curl')
  })
})

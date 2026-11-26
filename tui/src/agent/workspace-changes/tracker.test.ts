/**
 * The run-scoped port: one picture before the run, one at its end.
 *
 * These are the wiring cases — which backend a workspace gets, that the
 * fallback order works, that a failure is silence rather than an error, and
 * that a second finish cannot report the same changes twice.
 */
import { exec } from 'node:child_process'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { clearRemoteCapabilities, setRemoteCapabilities } from '../remote/capabilities.js'
import { runShell } from '../run-shell.js'
import { clearSessionWorkspaces, setSessionWorkspace } from '../session-workspace.js'
import type { RemoteShell } from './remote.js'
import { createWorkspaceChanges } from './tracker.js'

const run = promisify(execFile)
const tempDirs: string[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function gitRepo(): Promise<string> {
  const dir = await tempDir('waw-track-git-')
  await run('git', ['init', '-q'], { cwd: dir })
  await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\n')
  await run('git', ['add', '-A'], { cwd: dir })
  await run('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'init'], {
    cwd: dir,
  })
  return dir
}

const sh = promisify(exec)

/** The desktop's exec channel, run locally: `sh -c` on the host. */
function localSh(store: string): RemoteShell {
  return {
    async exec(command, opts) {
      try {
        const { stdout, stderr } = await sh(command, {
          cwd: opts?.cwd,
          env: { ...process.env, WAW_SNAPSHOT_DIR: store },
          shell: '/bin/sh',
        })
        return { stdout, stderr, exitCode: 0 }
      } catch (err) {
        const failure = err as { stdout?: string; stderr?: string; code?: number }
        return {
          stdout: failure.stdout ?? '',
          stderr: failure.stderr ?? '',
          exitCode: typeof failure.code === 'number' ? failure.code : 1,
        }
      }
    },
  }
}

afterEach(async () => {
  clearSessionWorkspaces()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('a local git workspace', () => {
  it('measures a script-written file and reports once', async () => {
    const dir = await gitRepo()
    const changes = createWorkspaceChanges({ root: dir })
    await changes.begin()

    // Through the agent's own shell (pwsh on Windows) — `printf` is not a command
    // there, and the file has to be written by something the tracker never sees.
    const script =
      process.platform === 'win32'
        ? "Set-Content -Path scripted.txt -Value @('a','b','c'); Set-Content -Path tracked.txt -Value @('one','two','three')"
        : `printf 'a\\nb\\nc\\n' > scripted.txt && printf 'one\\ntwo\\nthree\\n' > tracked.txt`
    const wrote = await runShell({ command: script, cwd: dir, timeoutMs: 30_000 })
    expect(wrote.exitCode).toBe(0)

    expect(await changes.finish()).toEqual([
      { path: 'scripted.txt', added: 3, removed: 0 },
      { path: 'tracked.txt', added: 1, removed: 0 },
    ])
    expect(await changes.finish()).toEqual([])
  })
})

describe('a local directory that is not a repository', () => {
  it('falls back to the two-manifest comparison', async () => {
    const dir = await tempDir('waw-track-plain-')
    await writeFile(join(dir, 'notes.txt'), 'a\n')
    const changes = createWorkspaceChanges({ root: dir })
    await changes.begin()

    await writeFile(join(dir, 'notes.txt'), 'a\nb\n')
    await mkdir(join(dir, 'sub'))
    await writeFile(join(dir, 'sub', 'new.md'), '# t\n')

    expect(await changes.finish()).toEqual([
      { path: 'notes.txt', added: 1, removed: 0 },
      { path: 'sub/new.md', added: 1, removed: 0 },
    ])
  })
})

describe('a remote workspace', () => {
  // The fake transport runs the snapshot scripts through `/bin/sh` and uses
  // `sed`/`printf`; that POSIX seam does not exist on a Windows test host. The
  // remote scripts are POSIX by contract (a Windows remote runs them in Git
  // Bash), so this is exercised on POSIX CI.
  it.skipIf(process.platform === 'win32')(
    'measures through the exec channel, whatever wrote the file',
    async () => {
      const dir = await tempDir('waw-track-remote-')
      await writeFile(join(dir, 'seed.txt'), 'x\n')
      setSessionWorkspace('sess-remote', { kind: 'remote', sshHost: 'test-host', root: dir })

      const changes = createWorkspaceChanges({
        root: dir,
        sessionId: 'sess-remote',
        shell: localSh(await tempDir('waw-track-store-')),
      })
      await changes.begin()

      // A shell one-liner: the redirect scan sees this one; the point is that the
      // snapshot sees it from the host's own state, with no local knowledge.
      await sh(`sed -i 's/x/y/' seed.txt && printf '1\\n2\\n' > made.txt`, { cwd: dir })

      expect(await changes.finish()).toEqual([
        { path: 'made.txt', added: 2, removed: 0 },
        { path: 'seed.txt', added: 0, removed: 0 },
      ])
    },
  )
})

describe('a workspace the snapshot cannot capture', () => {
  it('reports nothing and does not fail the run', async () => {
    const missing = join(tmpdir(), `waw-track-missing-${process.pid}-${Date.now()}`)
    const changes = createWorkspaceChanges({ root: missing })
    await changes.begin()
    expect(await changes.finish()).toEqual([])
  })
})

describe('a Windows remote workspace', () => {
  afterEach(() => clearRemoteCapabilities())

  const caps = {
    os: 'windows' as const,
    defaultShell: 'pwsh',
    shells: ['pwsh', 'gitbash'],
    posixShell: 'gitbash',
    posixScripts: true,
  }

  it('runs the POSIX snapshot scripts through the Git Bash the host reported', async () => {
    setSessionWorkspace('sess-win', {
      kind: 'remote',
      sshHost: 'win-host',
      root: 'C:/Users/q/ws',
    })
    setRemoteCapabilities('win-host', caps)
    const calls: Array<{ shell?: string }> = []
    const fake: RemoteShell = {
      async exec(_command, opts) {
        calls.push({ shell: opts?.shell })
        // The scripts cannot run against a C:/ path on this Linux test host;
        // the assertion is which shell they were sent to.
        return { stdout: '', stderr: '', exitCode: 1 }
      },
    }
    const changes = createWorkspaceChanges({
      root: 'C:/Users/q/ws',
      sessionId: 'sess-win',
      shell: fake,
    })
    await changes.begin()
    await changes.finish()
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((call) => call.shell === 'posix')).toBe(true)
  })

  it('asks the transport when the run starts before the bind ping landed', async () => {
    setSessionWorkspace('sess-race', {
      kind: 'remote',
      sshHost: 'race-host',
      root: 'C:/ws',
    })
    // Deliberately no setRemoteCapabilities: the host has not answered ping yet.
    const calls: Array<{ shell?: string }> = []
    let asked = 0
    const fake: RemoteShell = {
      async shellCapabilities() {
        asked += 1
        return caps
      },
      async exec(_command, opts) {
        calls.push({ shell: opts?.shell })
        return { stdout: '', stderr: '', exitCode: 1 }
      },
    }
    const changes = createWorkspaceChanges({
      root: 'C:/ws',
      sessionId: 'sess-race',
      shell: fake,
    })
    await changes.begin()
    await changes.finish()
    expect(asked).toBe(1)
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((call) => call.shell === 'posix')).toBe(true)
  })

  it('skips the scripts entirely when the host has no Git Bash', async () => {
    setSessionWorkspace('sess-win-only', {
      kind: 'remote',
      sshHost: 'win-only',
      root: 'C:/ws',
    })
    setRemoteCapabilities('win-only', {
      ...caps,
      shells: ['pwsh'],
      posixShell: '',
      posixScripts: false,
    })
    let calls = 0
    const fake: RemoteShell = {
      async exec() {
        calls += 1
        return { stdout: '', stderr: '', exitCode: 0 }
      },
    }
    const changes = createWorkspaceChanges({
      root: 'C:/ws',
      sessionId: 'sess-win-only',
      shell: fake,
    })
    await changes.begin()
    expect(await changes.finish()).toEqual([])
    expect(calls).toBe(0)
  })
})

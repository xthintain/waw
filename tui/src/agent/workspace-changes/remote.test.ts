/**
 * The remote scripts, run through a local shell.
 *
 * The desktop side never executes these itself: it hands the script to the Go
 * agent's `exec`, which runs `sh -c`. Testing them through a POSIX `sh` exercises
 * the same quoting, sorting and diff logic the host will see, and pins the two
 * properties that matter for a remote workspace: only CHANGED rows come back
 * (an exec result is capped at 512 KiB), and a workspace that is a subdirectory
 * of a repository still shows paths from its own root.
 */
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  parseManifestRows,
  RemoteGitSnapshot,
  RemoteManifestSnapshot,
  type RemoteShell,
} from './remote.js'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

/** `where.exe` hits on PATH, or none (and on POSIX, always none). */
function whereLines(exe: string): string[] {
  if (process.platform !== 'win32') return []
  try {
    return execFileSync('where.exe', [exe], { encoding: 'utf8' })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

/**
 * A POSIX `sh` this host can actually run, or null.
 *
 * The scripts are POSIX by contract — a Windows remote runs them in Git Bash —
 * but that does not tie EXECUTION to a POSIX host: Git for Windows ships
 * `sh`/`git`/`sed`/`printf`, and Windows is the main development machine. Probe
 * for one and skip only when the host truly has none; the parsing cases at the
 * bottom run everywhere.
 */
function findPosixShell(): string | null {
  if (process.platform !== 'win32') return existsSync('/bin/sh') ? '/bin/sh' : null
  const fromGit: string[] = []
  for (const git of whereLines('git.exe')) {
    // git.exe sits in <git>/cmd, <git>/bin or <git>/<arch>/bin.
    let dir = dirname(git)
    for (let i = 0; i < 4; i += 1) {
      fromGit.push(join(dir, 'usr', 'bin', 'sh.exe'), join(dir, 'bin', 'sh.exe'))
      dir = dirname(dir)
    }
  }
  // Git's own bash only: System32's `bash.exe` is the WSL launcher, a different
  // environment with different tools, and a wrong `sh` is worse than a skip.
  const gitBash = whereLines('bash.exe').filter((candidate) => /[\\/]git[\\/]/i.test(candidate))
  const candidates = [...whereLines('sh.exe'), ...fromGit, ...gitBash]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

/**
 * The PATH a real Git Bash session has: `sh` lives in `<git>/usr/bin`, and a
 * non-login `sh -c` does not add that directory itself — under PowerShell's
 * PATH `mkdir`/`rm`/`sed` are then missing even though `printf` (a builtin) works.
 */
function shellEnvFor(shell: string): NodeJS.ProcessEnv {
  const env = { ...process.env }
  env.PATH = [dirname(shell), env.PATH].filter(Boolean).join(delimiter)
  return env
}

/** A probed shell is only worth using if it can run the coreutils these fixtures need. */
function canRunScripts(shell: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'waw-sh-probe-'))
  try {
    execFileSync(shell, ['-c', 'mkdir -p p && printf x > p/a && rm -r p'], {
      cwd: dir,
      env: shellEnvFor(shell),
      stdio: 'ignore',
      windowsHide: true,
    })
    return true
  } catch {
    return false
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

const POSIX_SH = (() => {
  const shell = findPosixShell()
  return shell !== null && canRunScripts(shell) ? shell : null
})()

/**
 * A path the shell can compare: MSYS prints `git rev-parse` output with forward
 * slashes, so a backslash root would never match its own worktree in `case`.
 */
function shellPath(path: string): string {
  return process.platform === 'win32' ? path.replace(/\\/g, '/') : path
}

interface ShellResult {
  stdout: string
  stderr: string
  exitCode: number
}

/** Run a command through the same POSIX seam the snapshot scripts use. */
async function shRun(
  command: string,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<ShellResult> {
  if (!POSIX_SH) throw new Error('no POSIX shell on this host')
  try {
    const { stdout, stderr } = await execFileAsync(POSIX_SH, ['-c', command], {
      cwd: opts.cwd,
      env: { ...shellEnvFor(POSIX_SH), ...opts.env },
      timeout: opts.timeoutMs ?? 60_000,
      encoding: 'utf8',
      windowsHide: true,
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
}

/** Setup steps must fail loudly; the snapshots are what tolerate failure. */
async function shMust(
  command: string,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<ShellResult> {
  const result = await shRun(command, opts)
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `command failed (${result.exitCode}): ${command}`)
  }
  return result
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function gitRepo(): Promise<string> {
  const dir = await tempDir('waw-rgit-')
  await shMust('git init -q', { cwd: dir })
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\n')
  await writeFile(join(dir, 'gone.txt'), 'x\ny\nz\n')
  await shMust('git add -A && git -c user.email=a@b -c user.name=a commit -qm init', { cwd: dir })
  return dir
}

/** What the desktop does: run the script with sh and the agent's environment. */
function shShell(store: string): RemoteShell {
  return {
    async exec(command, opts) {
      return await shRun(command, {
        cwd: opts?.cwd,
        env: { WAW_SNAPSHOT_DIR: shellPath(store) },
        timeoutMs: opts?.timeoutMs,
      })
    },
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    // A git process that just exited can still hold the directory for a moment on
    // Windows (EBUSY), and a store being filled by it can look non-empty while it
    // drains (ENOTEMPTY). Node only retries these when asked.
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

// These drive the snapshot scripts through a POSIX `sh` with `git`/`printf`/`sed`.
// Git for Windows supplies that seam on the main development host too; a host
// without any POSIX shell skips them, and the pure parsing cases below still run.
describe.skipIf(!POSIX_SH)('remote git snapshot', () => {
  it('keeps a separate store per session', async () => {
    const dir = await gitRepo()
    const store = await tempDir('waw-rstore-')
    const shell = shShell(store)
    await new RemoteGitSnapshot(shell, shellPath(dir), 's1').begin()
    await new RemoteGitSnapshot(shell, shellPath(dir), 's2').begin()
    await new RemoteManifestSnapshot(shell, shellPath(dir), 's1').begin()
    const entries = await readdir(store)
    expect(entries.filter((name) => name.startsWith('git-'))).toHaveLength(2)
    expect(entries.filter((name) => name.startsWith('manifest-'))).toHaveLength(1)
  })

  it('reports what a shell command changed', async () => {
    const dir = await gitRepo()
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteGitSnapshot(shell, shellPath(dir))
    await snapshot.begin()
    await shMust(
      `printf 'a\\nb\\nc\\n' > made.txt && printf 'one\\ntwo\\nthree\\n' > a.txt && rm gone.txt`,
      {
        cwd: dir,
      },
    )
    expect(await snapshot.end()).toEqual([
      { path: 'a.txt', added: 1, removed: 0 },
      { path: 'gone.txt', added: 0, removed: 3 },
      { path: 'made.txt', added: 3, removed: 0 },
    ])
  })

  it('shows paths from the workspace root inside a larger repository', async () => {
    const repo = await gitRepo()
    const sub = join(repo, 'pkg')
    await mkdir(sub)
    await writeFile(join(sub, 'inside.txt'), 'a\n')
    await shMust('git add -A && git -c user.email=a@b -c user.name=a commit -qm pkg', { cwd: repo })
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteGitSnapshot(shell, shellPath(sub))
    await snapshot.begin()
    await writeFile(join(repo, 'outside.txt'), 'nope\n')
    await writeFile(join(sub, 'inside.txt'), 'a\nb\n')
    expect(await snapshot.end()).toEqual([{ path: 'inside.txt', added: 1, removed: 0 }])
  })

  it('fails over for a directory that is not a repository', async () => {
    const dir = await tempDir('waw-rplain-')
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteGitSnapshot(shell, shellPath(dir))
    await expect(snapshot.begin()).rejects.toThrow()
  })

  it('keeps the tree’s own state out of the run’s files', async () => {
    const dir = await gitRepo()
    await mkdir(join(dir, '.bdynd', 'timeline'), { recursive: true })
    await writeFile(join(dir, '.bdynd', 'timeline', 'index.sqlite'), 'db\n')
    // A tree project declares its state in the per-repo exclude file, which a
    // private store never reads without the mirror.
    await writeFile(join(dir, '.git', 'info', 'exclude'), '.bdynd/\n')
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteGitSnapshot(shell, shellPath(dir))
    await snapshot.begin()
    await mkdir(join(dir, '.bdynd', 'timeline', 'pending'), { recursive: true })
    await writeFile(join(dir, '.bdynd', 'timeline', 'index.sqlite-wal'), 'wal')
    await writeFile(join(dir, '.bdynd', 'timeline', 'index.sqlite-shm'), 'shm')
    await writeFile(join(dir, '.bdynd', 'timeline', 'pending', 'node-git:ca2d.block'), 'block')
    await writeFile(join(dir, 'real.ts'), 'x\n')
    expect(await snapshot.end()).toEqual([{ path: 'real.ts', added: 1, removed: 0 }])
  })

  it('drops internal paths an earlier store index had captured', async () => {
    const dir = await gitRepo()
    const base = await tempDir('waw-rstore-')
    const shell = shShell(base)
    const snapshot = new RemoteGitSnapshot(shell, shellPath(dir))
    await snapshot.begin()
    const store = join(base, (await readdir(base))[0] ?? '')
    await mkdir(join(dir, '.bdynd', 'timeline'), { recursive: true })
    const wal = join(dir, '.bdynd', 'timeline', 'index.sqlite-wal')
    await writeFile(wal, 'wal')
    // How a build from before this rule left the private index.
    await shMust('git update-index --add .bdynd/timeline/index.sqlite-wal', {
      cwd: dir,
      env: { GIT_DIR: shellPath(store), GIT_WORK_TREE: shellPath(dir) },
    })
    await writeFile(wal, 'wal-and-more')
    expect(await snapshot.end()).toEqual([])
    const { stdout } = await shMust('git ls-files', {
      cwd: store,
      env: { GIT_DIR: shellPath(store) },
    })
    expect(stdout).not.toContain('.bdynd')
  })
})

describe.skipIf(!POSIX_SH)('remote manifest snapshot', () => {
  it('reports added, modified and deleted files of a plain directory', async () => {
    const dir = await tempDir('waw-rplain-')
    await writeFile(join(dir, 'a.txt'), '1\n2\n')
    await writeFile(join(dir, 'gone.txt'), 'x\ny\n')
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteManifestSnapshot(shell, shellPath(dir))
    await snapshot.begin()
    await writeFile(join(dir, 'a.txt'), '1\n2\n3\n')
    await writeFile(join(dir, 'new.txt'), 'n\n')
    await shMust('rm gone.txt', { cwd: dir })
    expect(await snapshot.end()).toEqual([
      { path: 'a.txt', added: 1, removed: 0 },
      { path: 'gone.txt', added: 0, removed: 2 },
      { path: 'new.txt', added: 1, removed: 0 },
    ])
  })

  it('ignores the heavy directories', async () => {
    const dir = await tempDir('waw-rplain-')
    await shMust('mkdir -p node_modules/x && printf 1 > node_modules/x/a.js', { cwd: dir })
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteManifestSnapshot(shell, shellPath(dir))
    await snapshot.begin()
    await shMust('printf 2 > node_modules/x/a.js && printf hi > real.txt', { cwd: dir })
    expect(await snapshot.end()).toEqual([{ path: 'real.txt', added: 1, removed: 0 }])
  })

  it('follows the repository ignore rules when used on a git workspace', async () => {
    const dir = await gitRepo()
    await writeFile(join(dir, '.gitignore'), 'ignored/\n')
    await shMust('mkdir -p ignored && printf 1 > ignored/x.log', { cwd: dir })
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteManifestSnapshot(shell, shellPath(dir))
    await snapshot.begin()
    await shMust('printf 22 > ignored/x.log && printf hi > seen.txt', { cwd: dir })
    expect(await snapshot.end()).toEqual([{ path: 'seen.txt', added: 1, removed: 0 }])
  })
})

// The parse half of the manifest contract is pure: it runs on every host, POSIX
// shell or not.
describe('manifest row parsing', () => {
  it('reads A/M/D rows and the overflow marker', () => {
    const output = [
      'A\t-\t3\tnew.txt',
      'D\t2\t-\tgone.txt',
      'M\t4\t2\ta.txt',
      '#MORE\t-\t-\t7',
      '',
    ].join('\n')
    expect(parseManifestRows(output)).toEqual([
      { path: 'new.txt', added: 3, removed: 0 },
      { path: 'gone.txt', added: 0, removed: 2 },
      { path: 'a.txt', added: 0, removed: 2 },
      { path: '…其余 7 个文件未逐条列出', added: 0, removed: 0, unknown: true },
    ])
  })
})

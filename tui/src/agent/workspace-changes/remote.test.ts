/**
 * The remote scripts, run through a local shell.
 *
 * The desktop side never executes these itself: it hands the script to the Go
 * agent's `exec`, which runs `sh -c`. Testing them through `/bin/sh` exercises
 * the same quoting, sorting and diff logic the host will see, and pins the two
 * properties that matter for a remote workspace: only CHANGED rows come back
 * (an exec result is capped at 512 KiB), and a workspace that is a subdirectory
 * of a repository still shows paths from its own root.
 */
import { exec } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { RemoteGitSnapshot, RemoteManifestSnapshot, type RemoteShell } from './remote.js'

const run = promisify(exec)
const tempDirs: string[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function gitRepo(): Promise<string> {
  const dir = await tempDir('waw-rgit-')
  await run('git init -q', { cwd: dir })
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\n')
  await writeFile(join(dir, 'gone.txt'), 'x\ny\nz\n')
  await run('git add -A && git -c user.email=a@b -c user.name=a commit -qm init', { cwd: dir })
  return dir
}

/** What the desktop does: run the script with sh and the agent's environment. */
function shShell(store: string): RemoteShell {
  return {
    async exec(command, opts) {
      try {
        const { stdout, stderr } = await run(command, {
          cwd: opts?.cwd,
          env: { ...process.env, WAW_SNAPSHOT_DIR: store },
          shell: '/bin/sh',
          timeout: opts?.timeoutMs ?? 60_000,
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
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('remote git snapshot', () => {
  it('keeps a separate store per session', async () => {
    const dir = await gitRepo()
    const store = await tempDir('waw-rstore-')
    const shell = shShell(store)
    await new RemoteGitSnapshot(shell, dir, 's1').begin()
    await new RemoteGitSnapshot(shell, dir, 's2').begin()
    await new RemoteManifestSnapshot(shell, dir, 's1').begin()
    const entries = await readdir(store)
    expect(entries.filter((name) => name.startsWith('git-'))).toHaveLength(2)
    expect(entries.filter((name) => name.startsWith('manifest-'))).toHaveLength(1)
  })

  it('reports what a shell command changed', async () => {
    const dir = await gitRepo()
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteGitSnapshot(shell, dir)
    await snapshot.begin()
    await run(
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
    await run('git add -A && git -c user.email=a@b -c user.name=a commit -qm pkg', { cwd: repo })
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteGitSnapshot(shell, sub)
    await snapshot.begin()
    await writeFile(join(repo, 'outside.txt'), 'nope\n')
    await writeFile(join(sub, 'inside.txt'), 'a\nb\n')
    expect(await snapshot.end()).toEqual([{ path: 'inside.txt', added: 1, removed: 0 }])
  })

  it('fails over for a directory that is not a repository', async () => {
    const dir = await tempDir('waw-rplain-')
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteGitSnapshot(shell, dir)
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
    const snapshot = new RemoteGitSnapshot(shell, dir)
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
    const snapshot = new RemoteGitSnapshot(shell, dir)
    await snapshot.begin()
    const store = join(base, (await readdir(base))[0] ?? '')
    await mkdir(join(dir, '.bdynd', 'timeline'), { recursive: true })
    const wal = join(dir, '.bdynd', 'timeline', 'index.sqlite-wal')
    await writeFile(wal, 'wal')
    // How a build from before this rule left the private index.
    await run('git update-index --add .bdynd/timeline/index.sqlite-wal', {
      cwd: dir,
      env: { ...process.env, GIT_DIR: store, GIT_WORK_TREE: dir },
    })
    await writeFile(wal, 'wal-and-more')
    expect(await snapshot.end()).toEqual([])
    const { stdout } = await run('git ls-files', {
      cwd: store,
      env: { ...process.env, GIT_DIR: store },
    })
    expect(stdout).not.toContain('.bdynd')
  })
})

describe('remote manifest snapshot', () => {
  it('reports added, modified and deleted files of a plain directory', async () => {
    const dir = await tempDir('waw-rplain-')
    await writeFile(join(dir, 'a.txt'), '1\n2\n')
    await writeFile(join(dir, 'gone.txt'), 'x\ny\n')
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteManifestSnapshot(shell, dir)
    await snapshot.begin()
    await writeFile(join(dir, 'a.txt'), '1\n2\n3\n')
    await writeFile(join(dir, 'new.txt'), 'n\n')
    await run('rm gone.txt', { cwd: dir })
    expect(await snapshot.end()).toEqual([
      { path: 'a.txt', added: 1, removed: 0 },
      { path: 'gone.txt', added: 0, removed: 2 },
      { path: 'new.txt', added: 1, removed: 0 },
    ])
  })

  it('ignores the heavy directories', async () => {
    const dir = await tempDir('waw-rplain-')
    await run('mkdir -p node_modules/x && printf 1 > node_modules/x/a.js', { cwd: dir })
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteManifestSnapshot(shell, dir)
    await snapshot.begin()
    await run('printf 2 > node_modules/x/a.js && printf hi > real.txt', { cwd: dir })
    expect(await snapshot.end()).toEqual([{ path: 'real.txt', added: 1, removed: 0 }])
  })

  it('follows the repository ignore rules when used on a git workspace', async () => {
    const dir = await gitRepo()
    await writeFile(join(dir, '.gitignore'), 'ignored/\n')
    await run('mkdir -p ignored && printf 1 > ignored/x.log', { cwd: dir })
    const shell = shShell(await tempDir('waw-rstore-'))
    const snapshot = new RemoteManifestSnapshot(shell, dir)
    await snapshot.begin()
    await run('printf 22 > ignored/x.log && printf hi > seen.txt', { cwd: dir })
    expect(await snapshot.end()).toEqual([{ path: 'seen.txt', added: 1, removed: 0 }])
  })
})

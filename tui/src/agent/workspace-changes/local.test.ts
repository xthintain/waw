/**
 * The local halves of the workspace snapshot: a git workspace measured as two
 * trees, a plain directory measured as two manifests.
 *
 * The case that motivated this is in here: a file written by a SHELL command,
 * which the per-call redirect scan cannot see when the command is a script.
 */
import { exec } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { runShell } from '../run-shell.js'
import { LocalGitSnapshot } from './git-local.js'
import { captureLocalManifest, diffManifests } from './manifest.js'
import { capRows } from './rows.js'

const run = promisify(exec)

const tempDirs: string[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function gitRepo(): Promise<string> {
  const dir = await tempDir('waw-git-')
  await run('git init -q', { cwd: dir })
  await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\nthree\n')
  await writeFile(join(dir, 'keep.txt'), 'a\nb\n')
  await run('git add -A && git -c user.email=a@b -c user.name=a commit -qm init', { cwd: dir })
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('manifest diff', () => {
  it('reports additions, deletions and net line moves', () => {
    const before = new Map([
      ['a.txt', { size: 4, mtimeMs: 1, lines: 2 }],
      ['gone.txt', { size: 9, mtimeMs: 1, lines: 4 }],
      ['same.txt', { size: 3, mtimeMs: 1, lines: 1 }],
    ])
    const after = new Map([
      ['a.txt', { size: 7, mtimeMs: 2, lines: 4 }],
      ['same.txt', { size: 3, mtimeMs: 1, lines: 1 }],
      ['new.txt', { size: 5, mtimeMs: 2, lines: 3 }],
    ])
    expect(diffManifests(before, after)).toEqual([
      { path: 'a.txt', added: 2, removed: 0 },
      { path: 'new.txt', added: 3, removed: 0 },
      { path: 'gone.txt', added: 0, removed: 4 },
    ])
  })

  it('keeps a changed file without a count, as unknown', () => {
    const before = new Map([['bin.dat', { size: 10, mtimeMs: 1, lines: null }]])
    const after = new Map([['bin.dat', { size: 12, mtimeMs: 2, lines: null }]])
    expect(diffManifests(before, after)).toEqual([
      { path: 'bin.dat', added: 0, removed: 0, unknown: true },
    ])
  })

  it('ignores a same-size rewrite only when the stamp did not move', () => {
    const before = new Map([['a.txt', { size: 4, mtimeMs: 5, lines: 2 }]])
    const after = new Map([['a.txt', { size: 4, mtimeMs: 6, lines: 2 }]])
    expect(diffManifests(before, after)).toEqual([{ path: 'a.txt', added: 0, removed: 0 }])
  })
})

describe('a plain directory', () => {
  it('sees a file written by a shell script', async () => {
    const dir = await tempDir('waw-plain-')
    await writeFile(join(dir, 'existing.txt'), 'a\nb\n')
    const before = await captureLocalManifest(dir, { signal: undefined })
    // Through the agent's own shell: the fixture is a script the snapshot cannot
    // watch, and POSIX `printf`/`rm` only exist on a Windows host inside Git Bash.
    const script =
      process.platform === 'win32'
        ? "Set-Content -Path generated.txt -Value @('one','two','three'); Remove-Item existing.txt"
        : `printf 'one\\ntwo\\nthree\\n' > generated.txt && rm existing.txt`
    const wrote = await runShell({ command: script, cwd: dir, timeoutMs: 30_000 })
    expect(wrote.exitCode).toBe(0)
    const after = await captureLocalManifest(dir, {})
    expect(diffManifests(before, after)).toEqual([
      { path: 'generated.txt', added: 3, removed: 0 },
      { path: 'existing.txt', added: 0, removed: 2 },
    ])
  })

  it('counts a modified file by its net line move', async () => {
    const dir = await tempDir('waw-plain-')
    await writeFile(join(dir, 'a.txt'), '1\n2\n3\n')
    const before = await captureLocalManifest(dir, {})
    await writeFile(join(dir, 'a.txt'), '1\n2\n3\n4\n5\n')
    const after = await captureLocalManifest(dir, {})
    expect(diffManifests(before, after)).toEqual([{ path: 'a.txt', added: 2, removed: 0 }])
  })

  it('skips the heavy directories a project does not own', async () => {
    const dir = await tempDir('waw-plain-')
    await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(dir, 'node_modules', 'pkg', 'index.js'), 'x')
    const before = await captureLocalManifest(dir, {})
    expect([...before.keys()]).toEqual([])
  })
})

describe('a git workspace', () => {
  it('measures a shell-written file, a modification and a deletion', async () => {
    const dir = await gitRepo()
    const store = await tempDir('waw-store-')
    const snapshot = new LocalGitSnapshot(dir, undefined, store)
    await snapshot.begin()
    // Not a redirect on a known path: a writer outside the tool's own edit path
    // (a shell loop, here modelled with the same filesystem effect).
    await writeFile(join(dir, 'from-shell.txt'), 'line 1\nline 2\nline 3\n')
    await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\nthree\nfour\n')
    await rm(join(dir, 'keep.txt'))
    const rows = await snapshot.end()
    expect(rows).toEqual([
      { path: 'from-shell.txt', added: 3, removed: 0 },
      { path: 'keep.txt', added: 0, removed: 2 },
      { path: 'tracked.txt', added: 1, removed: 0 },
    ])
  })

  it('records a binary change without inventing a number', async () => {
    const dir = await tempDir('waw-git-')
    await run('git init -q', { cwd: dir })
    await writeFile(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3]))
    await run('git add -A && git -c user.email=a@b -c user.name=a commit -qm init', { cwd: dir })
    const store = await tempDir('waw-store-')
    const snapshot = new LocalGitSnapshot(dir, undefined, store)
    await snapshot.begin()
    await writeFile(join(dir, 'blob.bin'), Buffer.from([0, 9, 9, 9, 9]))
    expect(await snapshot.end()).toEqual([
      { path: 'blob.bin', added: 0, removed: 0, unknown: true },
    ])
  })

  it('does not touch the project index', async () => {
    const dir = await gitRepo()
    const store = await tempDir('waw-store-')
    const snapshot = new LocalGitSnapshot(dir, undefined, store)
    await snapshot.begin()
    await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\nthree\nfour\n')
    await snapshot.end()
    const { stdout } = await run('git status --porcelain', { cwd: dir })
    expect(stdout.trim()).toBe('M tracked.txt')
  })

  it('keeps the tree’s own state out of the run’s files', async () => {
    const dir = await gitRepo()
    await mkdir(join(dir, '.bdynd', 'timeline'), { recursive: true })
    await writeFile(join(dir, '.bdynd', 'timeline', 'index.sqlite'), 'db\n')
    // A tree project declares its state in the per-repo exclude file; the
    // private store reads its own, so this rule has to be mirrored in.
    await writeFile(join(dir, '.git', 'info', 'exclude'), '.bdynd/\n')
    const store = await tempDir('waw-store-')
    const snapshot = new LocalGitSnapshot(dir, undefined, store)
    await snapshot.begin()
    await mkdir(join(dir, '.bdynd', 'timeline', 'pending'), { recursive: true })
    await writeFile(join(dir, '.bdynd', 'timeline', 'index.sqlite-wal'), 'wal')
    await writeFile(join(dir, '.bdynd', 'timeline', 'index.sqlite-shm'), 'shm')
    await writeFile(join(dir, '.bdynd', 'timeline', 'pending', 'node-git:ca2d.block'), 'block')
    await mkdir(join(dir, '.waw', 'plans'), { recursive: true })
    await writeFile(join(dir, '.waw', 'plans', 'p.md'), '# plan\n')
    await writeFile(join(dir, 'real.ts'), 'x\n')
    expect(await snapshot.end()).toEqual([{ path: 'real.ts', added: 1, removed: 0 }])
  })

  it('mirrors the repository exclude file for a workspace below it', async () => {
    const repo = await gitRepo()
    const sub = join(repo, 'pkg')
    await mkdir(sub)
    await writeFile(join(sub, 'inside.txt'), 'a\n')
    await run('git add -A && git -c user.email=a@b -c user.name=a commit -qm pkg', { cwd: repo })
    // The rule lives in the repository root, one level above the workspace.
    await writeFile(join(repo, '.git', 'info', 'exclude'), 'secret/\n')
    const store = await tempDir('waw-store-')
    const snapshot = new LocalGitSnapshot(sub, undefined, store)
    await snapshot.begin()
    await mkdir(join(sub, 'secret'))
    await writeFile(join(sub, 'secret', 'x.log'), '1\n')
    await writeFile(join(sub, 'inside.txt'), 'a\nb\n')
    expect(await snapshot.end()).toEqual([{ path: 'inside.txt', added: 1, removed: 0 }])
  })

  it('untracks internal paths an earlier store index had captured', async () => {
    const dir = await gitRepo()
    const store = await tempDir('waw-store-')
    const first = new LocalGitSnapshot(dir, undefined, store)
    await first.begin()
    await mkdir(join(dir, '.bdynd', 'timeline'), { recursive: true })
    const wal = join(dir, '.bdynd', 'timeline', 'index.sqlite-wal')
    await writeFile(wal, 'wal')
    // How a build from before this rule left the store: the private index
    // tracks the timeline's own file.
    const [storeEntry] = await readdir(store)
    const storeGit: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_DIR: join(store, storeEntry ?? ''),
      GIT_WORK_TREE: dir,
    }
    await run('git update-index --add .bdynd/timeline/index.sqlite-wal', {
      cwd: dir,
      env: storeGit,
    })
    await writeFile(wal, 'wal-and-more')
    expect((await first.end()).map((row) => row.path)).toContain('.bdynd/timeline/index.sqlite-wal')

    // Same store, new run: the index still tracks that path, and the WAL keeps
    // changing, so it must be dropped rather than reported as an edit.
    const second = new LocalGitSnapshot(dir, undefined, store)
    await second.begin()
    await writeFile(wal, 'wal-again')
    expect(await second.end()).toEqual([])
  })

  it('keeps one store per session so staggered runs have separate baselines', async () => {
    const dir = await gitRepo()
    const store = await tempDir('waw-store-')
    const first = new LocalGitSnapshot(dir, undefined, store, 's1')
    await first.begin()
    await writeFile(join(dir, 'one.txt'), 'one\n')
    const second = new LocalGitSnapshot(dir, undefined, store, 's2')
    await second.begin()
    await writeFile(join(dir, 'two.txt'), 'two\n')

    // Each run measures from its own baseline: the first sees both files, the
    // second only the file written after it began.
    expect((await first.end()).map((row) => row.path)).toEqual(['one.txt', 'two.txt'])
    expect((await second.end()).map((row) => row.path)).toEqual(['two.txt'])

    // A later run of the same conversation reuses its store instead of adding
    // another index beside it.
    const again = new LocalGitSnapshot(dir, undefined, store, 's1')
    await again.begin()
    const stores = (await readdir(store)).filter((name) => name.startsWith('git-'))
    expect(stores).toHaveLength(2)
  })
})

describe('row cap', () => {
  it('folds the tail into one acknowledged line', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ path: `f${i}.txt`, added: 1, removed: 0 }))
    const capped = capRows(rows, 3)
    expect(capped).toHaveLength(4)
    expect(capped[0]?.path).toBe('f0.txt')
    expect(capped[3]).toEqual({
      path: '…其余 2 个文件未逐条列出',
      added: 0,
      removed: 0,
      unknown: true,
    })
  })
})

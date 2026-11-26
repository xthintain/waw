/**
 * A git workspace's changes, measured as two trees.
 *
 * The capture never touches the project's own index or object store in a way
 * the user can see: it uses a private `GIT_DIR` under the app data directory,
 * borrows the project's objects through `objects/info/alternates`, and starts
 * its index from a copy of the project's index so an unchanged file is never
 * rehashed. Each capture adds only the files whose stat changed and writes a
 * tree; the run's answer is `git diff --numstat` between its first and last
 * tree. That is the same shape the mature agents use, and it catches writes
 * however they happened — a shell command, a script, a formatter.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { renameWithRetry } from '../../local/atomic-rename.js'
import { copyFile, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { FileEditDelta } from '../file-edit-ledger.js'

interface GitRun {
  stdout: Buffer
  stderr: Buffer
  code: number
}

const GIT_TIMEOUT_MS = 30_000

function runGit(
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; stdin?: Buffer; signal?: AbortSignal },
): Promise<GitRun> {
  return new Promise((resolveRun, reject) => {
    const child = spawn('git', args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      windowsHide: true,
      signal: options.signal,
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    const timer = setTimeout(() => child.kill('SIGKILL'), GIT_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        code: code ?? -1,
      })
    })
    if (options.stdin) child.stdin.end(options.stdin)
    else child.stdin.end()
  })
}

/**
 * The private store's directory. A session gets its own so two conversations
 * in one project never write each other's index: the shared store would make
 * the second run's baseline an index the first run had already advanced.
 */
function storeDirFor(worktree: string, override?: string, sessionId?: string): string {
  const base =
    override?.trim() || process.env.WAW_SNAPSHOT_DIR?.trim() || join(homedir(), '.waw', 'snapshots')
  const scope = sessionId?.trim() ? `${worktree}\0${sessionId.trim()}` : worktree
  const key = createHash('sha1').update(scope).digest('hex').slice(0, 16)
  return join(base, `git-${key}`)
}

function treePaths(buffer: Buffer): string[] {
  return buffer
    .toString('utf8')
    .split('\0')
    .filter((value) => value.length > 0)
}

/**
 * Directories the app itself keeps in a project. They are bookkeeping, never
 * the agent's work: the timeline's SQLite database and content store, and the
 * product's plans/design files.
 */
const INTERNAL_DIRS = ['.bdynd/', '.waw/'] as const

function isInternalPath(path: string): boolean {
  return INTERNAL_DIRS.some((dir) => path === dir.slice(0, -1) || path.startsWith(dir))
}

export class LocalGitSnapshot {
  private store = ''
  private worktree = ''
  private gitDir = ''
  private commonDir = ''
  private scope = '.'
  private treeA: string | null = null

  constructor(
    private readonly root: string,
    private readonly signal?: AbortSignal,
    /** Where the private GIT_DIR lives; defaults to `<home>/.waw/snapshots`. */
    private readonly storeBase?: string,
    private readonly sessionId?: string,
  ) {}

  async begin(): Promise<void> {
    const top = await this.git(['rev-parse', '--show-toplevel'])
    this.worktree = resolve(this.root, top.trim())
    const rel = relative(this.worktree, this.root)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`workspace ${this.root} is outside its git worktree`)
    }
    this.scope = rel ? rel.split(sep).join('/') : '.'
    this.gitDir = (await this.git(['rev-parse', '--absolute-git-dir'])).trim()
    // Relative to the work tree root, not to a workspace below it.
    this.commonDir = resolve(
      this.worktree,
      (await this.git(['rev-parse', '--git-common-dir'])).trim(),
    )
    this.store = storeDirFor(this.worktree, this.storeBase, this.sessionId)
    await this.prepareStore()
    this.treeA = await this.capture()
  }

  async end(): Promise<FileEditDelta[]> {
    if (!this.treeA) return []
    const treeB = await this.capture()
    return await this.diff(this.treeA, treeB)
  }

  private async git(args: string[], env?: NodeJS.ProcessEnv, stdin?: Buffer): Promise<string> {
    const result = await runGit(args, {
      cwd: this.worktree || this.root,
      ...(env ? { env } : {}),
      ...(stdin ? { stdin } : {}),
      ...(this.signal ? { signal: this.signal } : {}),
    })
    if (result.code !== 0) {
      const reason = result.stderr.toString('utf8').trim() || `exit ${result.code}`
      throw new Error(`git ${args[0]}: ${reason}`)
    }
    return result.stdout.toString('utf8')
  }

  /** Reuse the project's objects and its stat cache through a copy of its index. */
  private async prepareStore(): Promise<void> {
    if (!existsSync(join(this.store, 'HEAD'))) {
      await mkdir(this.store, { recursive: true })
      // `GIT_DIR` makes init write the repository layout INTO the store, which
      // is what every later command points at. Without it, init would create
      // `<store>/.git` and the store itself would not be a repository.
      await runGit(['init', '--quiet'], {
        cwd: this.store,
        env: { ...process.env, GIT_DIR: this.store },
        ...(this.signal ? { signal: this.signal } : {}),
      }).catch(() => undefined)
      const objects = join(this.commonDir, 'objects')
      if (existsSync(objects)) {
        await mkdir(join(this.store, 'objects', 'info'), { recursive: true })
        await writeFile(join(this.store, 'objects', 'info', 'alternates'), `${objects}\n`, 'utf8')
      }
      await this.seedIndex()
    }
    await this.mirrorExcludes()
  }

  /**
   * The project's per-repository exclude rules, for the private store.
   *
   * `--exclude-standard` reads `$GIT_DIR/info/exclude`, and `$GIT_DIR` here is
   * the private store — the project's own `info/exclude` is never consulted.
   * That file is exactly where a tree project keeps `.bdynd/` (it is not in
   * `.gitignore`, which is the project's to own), so without this mirror a
   * capture taken while the app runs reports the timeline's own SQLite WAL and
   * pending node blocks as files the agent just wrote.
   *
   * `.gitignore` files need no mirroring: they live in the work tree, which
   * every command already points at.
   */
  private async mirrorExcludes(): Promise<void> {
    let project = ''
    for (const dir of [this.commonDir, this.gitDir]) {
      const text = await readFile(join(dir, 'info', 'exclude'), 'utf8').catch(() => null)
      if (text !== null) {
        project = text
        break
      }
    }
    const mirrored = project && !project.endsWith('\n') ? `${project}\n` : project
    await mkdir(join(this.store, 'info'), { recursive: true })
    await writeFile(
      join(this.store, 'info', 'exclude'),
      `${mirrored}${INTERNAL_DIRS.join('\n')}\n`,
      'utf8',
    )
    await this.dropInternalFromIndex()
  }

  /**
   * A store outlives the run that created it, so an index written before the
   * internal directories were excluded still tracks them. Those files change
   * constantly (a live SQLite WAL), which would keep surfacing them as edits;
   * untrack them once, keeping the rest of the stat cache.
   */
  private async dropInternalFromIndex(): Promise<void> {
    if (!existsSync(join(this.store, 'index'))) return
    // `update-index` refuses to run outside a work tree, and the index paths
    // are relative to the project's.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_DIR: this.store,
      GIT_WORK_TREE: this.worktree,
    }
    const signal = this.signal ? { signal: this.signal } : {}
    const listed = await runGit(['ls-files', '-z'], { cwd: this.store, env, ...signal })
    if (listed.code !== 0) return
    const internal = treePaths(listed.stdout).filter((path) => isInternalPath(path))
    if (internal.length === 0) return
    await runGit(['update-index', '--force-remove', '-z', '--stdin'], {
      cwd: this.store,
      env,
      stdin: Buffer.from(internal.map((path) => `${path}\0`).join(''), 'utf8'),
      ...signal,
    })
  }

  private async seedIndex(): Promise<void> {
    const source = join(this.gitDir, 'index')
    if (!existsSync(source)) return
    const target = join(this.store, 'index')
    try {
      await copyFile(source, target)
      // Git uses the index's mtime to tell a racily-clean entry from a stale one.
      const info = await stat(source)
      await utimes(target, info.atime, info.mtime)
    } catch {
      await rm(target, { force: true }).catch(() => undefined)
    }
  }

  private async capture(): Promise<string> {
    const storeIndex = join(this.store, 'index')
    const tmp = join(
      this.store,
      `index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    )
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_DIR: this.store,
      GIT_WORK_TREE: this.worktree,
      GIT_INDEX_FILE: tmp,
    }

    const attempt = async (): Promise<string> => {
      await rm(tmp, { force: true }).catch(() => undefined)
      if (existsSync(storeIndex)) {
        await copyFile(storeIndex, tmp)
        const info = await stat(storeIndex)
        await utimes(tmp, info.atime, info.mtime)
      }
      const changed = await runGit(
        ['--literal-pathspecs', 'diff-files', '--name-only', '-z', '--', this.scope],
        { cwd: this.worktree, env, ...(this.signal ? { signal: this.signal } : {}) },
      )
      if (changed.code !== 0)
        throw new Error(changed.stderr.toString('utf8').trim() || 'git diff-files failed')
      const untracked = await runGit(
        [
          '--literal-pathspecs',
          'ls-files',
          '--others',
          '--exclude-standard',
          '-z',
          '--',
          this.scope,
        ],
        { cwd: this.worktree, env, ...(this.signal ? { signal: this.signal } : {}) },
      )
      if (untracked.code !== 0) {
        throw new Error(untracked.stderr.toString('utf8').trim() || 'git ls-files failed')
      }
      const changedPaths = treePaths(changed.stdout)
      const untrackedPaths = treePaths(untracked.stdout)
      if (changedPaths.length + untrackedPaths.length > 0) {
        const stdin = Buffer.from(
          [...changedPaths, ...untrackedPaths].map((path) => `${path}\0`).join(''),
          'utf8',
        )
        const updated = await runGit(
          ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'],
          { cwd: this.worktree, env, stdin, ...(this.signal ? { signal: this.signal } : {}) },
        )
        if (updated.code !== 0) {
          throw new Error(updated.stderr.toString('utf8').trim() || 'git update-index failed')
        }
      }
      const written = await runGit(['write-tree'], {
        cwd: this.worktree,
        env,
        ...(this.signal ? { signal: this.signal } : {}),
      })
      const tree = written.stdout.toString('utf8').trim()
      if (written.code !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) {
        throw new Error(written.stderr.toString('utf8').trim() || 'git write-tree failed')
      }
      await this.installIndex(tmp)
      return tree
    }

    try {
      return await attempt()
    } catch (err) {
      // A store index that git cannot read is a cache, not data: drop it and
      // rebuild from an empty index (slower once, correct always).
      await rm(storeIndex, { force: true }).catch(() => undefined)
      try {
        return await attempt()
      } catch {
        throw err
      }
    } finally {
      await rm(tmp, { force: true }).catch(() => undefined)
    }
  }

  private async installIndex(tmp: string): Promise<void> {
    const target = join(this.store, 'index')
    try {
      await renameWithRetry(tmp, target)
    } catch {
      await rm(target, { force: true }).catch(() => undefined)
      await renameWithRetry(tmp, target).catch(() => undefined)
    }
  }

  private async diff(a: string, b: string): Promise<FileEditDelta[]> {
    const result = await runGit(['diff', '--numstat', '-z', '-M', a, b], {
      cwd: this.store,
      env: { ...process.env, GIT_DIR: this.store },
      ...(this.signal ? { signal: this.signal } : {}),
    })
    if (result.code !== 0) {
      throw new Error(result.stderr.toString('utf8').trim() || 'git diff failed')
    }
    return parseNumstat(result.stdout.toString('utf8'), (path) => this.displayPath(path))
  }

  private displayPath(path: string): string | null {
    const abs = resolve(this.worktree, path)
    const rel = relative(this.root, abs)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
    return rel.split(sep).join('/')
  }
}

/**
 * `git diff --numstat -z` records: `added\tremoved\tpath\0`, and for a rename
 * `added\tremoved\t\0old\0new\0` (the path fields follow the empty one). A
 * binary file's counts are `-`, which the ledger records as unknown.
 */
export function parseNumstat(
  output: string,
  display: (path: string) => string | null,
): FileEditDelta[] {
  const tokens = output.split('\0')
  const rows: FileEditDelta[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? ''
    if (!token) continue
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(token)
    if (!match) continue
    let path = match[3] ?? ''
    if (path === '') {
      const oldPath = tokens[i + 1] ?? ''
      path = tokens[i + 2] ?? oldPath
      i += 2
    }
    if (!path) continue
    const shown = display(path)
    if (!shown) continue
    const added = match[1] === '-' ? null : Number(match[1])
    const removed = match[2] === '-' ? null : Number(match[2])
    if (added === null || removed === null) {
      rows.push({ path: shown, added: 0, removed: 0, unknown: true })
      continue
    }
    rows.push({ path: shown, added, removed })
  }
  return rows
}

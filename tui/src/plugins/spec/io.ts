/**
 * Where spec artifacts are read and written.
 *
 * Specs are project content, so they belong on whichever machine the
 * conversation's workspace lives on. The service used node:fs directly, which
 * made a remote binding a refusal; this seam lets the same service run against
 * the remote agent's file primitives instead. Paths are built with the io's own
 * join/dirname because a remote workspace is POSIX even when the desktop runs on
 * Windows.
 */
import { lstat, mkdir, open, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, posix, relative, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { mkdirCommand } from '../../agent/remote/commands.js'
import { normalizeRemoteRoot, remoteFlavorOf, toForwardSlashes } from '../../agent/remote/flavor.js'
import type { RemotePrimitives } from '../../agent/remote/routing.js'
import { resolveRemotePath } from '../../agent/remote/paths.js'
import { resolvePathAgainstRoots } from '../../agent/tools/resolve-path.js'
import { renameWithRetry } from '../../local/atomic-rename.js'

export interface SpecIo {
  join(...parts: string[]): string
  dirname(path: string): string
  read(path: string): Promise<string>
  write(path: string, text: string): Promise<void>
  mkdir(path: string): Promise<void>
  readdir(path: string): Promise<string[]>
  /** `null` when the path does not exist; never throws for a missing path. */
  stat(path: string): Promise<{ isDirectory: boolean; mtimeMs: number } | null>
}

const localSpecIos = new WeakSet<SpecIo>()
let specTempSeq = 0

/**
 * Skip rewriting `specs/<id>/index.json` when everything except `updatedAt`
 * is unchanged. Temp+rename bumps the parent feature directory's mtime, which
 * would otherwise flip `listFeatureIds` order during `scanWorkspace` (mirroring
 * Rust `spec_store.rs::feature_index_unchanged`).
 */
async function isUnchangedFeatureIndex(abs: string, nextText: string): Promise<boolean> {
  if (basename(abs) !== 'index.json') return false
  if (basename(dirname(dirname(abs))) !== 'specs') return false
  let existing: string
  try {
    existing = await readFile(abs, 'utf8')
  } catch {
    return false
  }
  if (existing === nextText) return true
  try {
    const cur = JSON.parse(existing) as unknown
    const nxt = JSON.parse(nextText) as unknown
    if (!cur || !nxt || typeof cur !== 'object' || typeof nxt !== 'object') return false
    if (Array.isArray(cur) || Array.isArray(nxt)) return false
    const curCopy = { ...(cur as Record<string, unknown>) }
    const nxtCopy = { ...(nxt as Record<string, unknown>) }
    delete curCopy.updatedAt
    delete nxtCopy.updatedAt
    return isDeepStrictEqual(curCopy, nxtCopy)
  } catch {
    return false
  }
}

export function isLocalSpecIo(io: SpecIo): boolean {
  return localSpecIos.has(io)
}

/**
 * Walk every path segment from `workspaceRoot` down to `fencedAbs` with `lstat`
 * and refuse any symlink component (even when its target stays inside the
 * workspace), matching Rust `fence_write_rel` / `ensure_dir_rel`.
 */
export async function assertNoSymlinkComponents(
  workspaceRoot: string,
  fencedAbs: string,
): Promise<void> {
  const base = resolve(workspaceRoot)
  const rel = relative(base, fencedAbs)
  if (!rel) return
  let current = base
  for (const segment of rel.split(/[\\/]/)) {
    if (!segment || segment === '.') continue
    current = join(current, segment)
    try {
      const st = await lstat(current)
      if (st.isSymbolicLink()) {
        throw new Error(`拒绝通过符号链接写入：${current}`)
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') continue
      throw err
    }
  }
}

export const localSpecIo: SpecIo = {
  join,
  dirname,
  read: (path) => readFile(path, 'utf8'),
  write: async (path, text) => {
    await writeFile(path, text, 'utf8')
  },
  mkdir: async (path) => {
    await mkdir(path, { recursive: true })
  },
  readdir: (path) => readdir(path),
  stat: async (path) => {
    try {
      const st = await stat(path)
      return { isDirectory: st.isDirectory(), mtimeMs: st.mtimeMs }
    } catch {
      return null
    }
  },
}
localSpecIos.add(localSpecIo)

/**
 * Fenced, atomic local Spec IO bound to one workspace root.
 *
 * Reads reject traversal and symlink escapes outside `workspaceRoot`; writes
 * and directory creation also refuse any symlink component inside the
 * workspace and publish files through a unique sibling temp file +
 * `renameWithRetry`.
 */
export function createLocalSpecIo(workspaceRoot: string): SpecIo {
  const base = resolve(workspaceRoot)
  const assertInside = (targetPath: string): string => {
    const resolved = resolvePathAgainstRoots(base, targetPath)
    if (!resolved.ok) throw new Error(resolved.reason)
    return resolved.path
  }

  const io: SpecIo = {
    join,
    dirname,
    read: async (path) => readFile(assertInside(path), 'utf8'),
    write: async (path, text) => {
      const abs = assertInside(path)
      await assertNoSymlinkComponents(base, abs)
      if (await isUnchangedFeatureIndex(abs, text)) return
      await mkdir(dirname(abs), { recursive: true })
      const tmp = `${abs}.${process.pid}.${specTempSeq++}.tmp`
      let created = false
      try {
        const handle = await open(tmp, 'wx')
        created = true
        try {
          await handle.writeFile(text, 'utf8')
        } finally {
          await handle.close()
        }
        await assertNoSymlinkComponents(base, abs)
        await renameWithRetry(tmp, abs)
      } catch (err) {
        if (created) await unlink(tmp).catch(() => {})
        throw err
      }
    },
    mkdir: async (path) => {
      const abs = assertInside(path)
      await assertNoSymlinkComponents(base, abs)
      try {
        const st = await lstat(abs)
        if (!st.isDirectory()) {
          throw new Error(`expected directory: ${abs}`)
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw err
      }
      await mkdir(abs, { recursive: true })
    },
    readdir: async (path) => readdir(assertInside(path)),
    stat: async (path) => {
      // Validate outside try/catch so workspace/symlink escapes always throw
      // instead of masquerading as a missing path.
      const abs = assertInside(path)
      try {
        const st = await stat(abs)
        return { isDirectory: st.isDirectory(), mtimeMs: st.mtimeMs }
      } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null
        throw err
      }
    },
  }
  localSpecIos.add(io)
  return io
}

/**
 * `join` for a Windows remote root: forward slashes, drive root preserved.
 * (`posix.join` would turn `C:/` into `C:/` only by accident and would not
 * understand a later absolute segment.)
 */
function joinWindowsRemote(...parts: string[]): string {
  let acc = ''
  for (const part of parts) {
    const text = toForwardSlashes(part)
    if (!text) continue
    if (/^[A-Za-z]:\//.test(text) || text.startsWith('/')) acc = text
    else acc = acc ? `${acc.replace(/\/+$/, '')}/${text}` : text
  }
  return normalizeRemoteRoot(acc)
}

function windowsDirname(path: string): string {
  const dir = normalizeRemoteRoot(path)
  if (/^[A-Za-z]:\/$/.test(dir)) return dir
  const cut = dir.lastIndexOf('/')
  return cut <= 2 ? `${dir.slice(0, 2)}/` : dir.slice(0, cut)
}

/** Spec IO over one remote conversation's workspace. */
export function remoteSpecIo(primitives: RemotePrimitives, root: string): SpecIo {
  const flavor = remoteFlavorOf(root)
  const inside = (path: string): string => {
    const resolved = resolveRemotePath([root], path)
    if (!resolved.ok) throw new Error(`spec 路径越出远端工作区：${path}（${resolved.reason}）`)
    return resolved.path
  }

  return {
    join: (...parts) => (flavor === 'windows' ? joinWindowsRemote(...parts) : posix.join(...parts)),
    dirname: (path) => (flavor === 'windows' ? windowsDirname(path) : posix.dirname(path)),
    read: async (path) => primitives.readFile(inside(path)),
    write: async (path, text) => {
      await primitives.writeFile(inside(path), text, { mkdir: true })
    },
    mkdir: async (path) => {
      const dir = inside(path)
      const result = await primitives.exec(mkdirCommand(flavor, dir), { cwd: root })
      if (result.exitCode !== 0) {
        throw new Error((result.stderr || result.stdout).trim() || `mkdir failed: ${dir}`)
      }
    },
    readdir: async (path) => {
      const result = await primitives.listDir(inside(path))
      return result.entries.map((entry) => entry.name)
    },
    stat: async (path) => {
      try {
        const st = await primitives.stat(inside(path))
        return { isDirectory: st.isDir, mtimeMs: Date.parse(st.modTime) || 0 }
      } catch {
        return null
      }
    },
  }
}

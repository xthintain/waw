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
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { mkdirCommand } from '../../agent/remote/commands.js'
import { normalizeRemoteRoot, remoteFlavorOf, toForwardSlashes } from '../../agent/remote/flavor.js'
import type { RemotePrimitives } from '../../agent/remote/routing.js'
import { resolveRemotePath } from '../../agent/remote/paths.js'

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

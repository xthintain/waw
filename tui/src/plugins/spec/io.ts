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
import type { RemotePrimitives } from '../../agent/remote/routing.js'
import { resolveRemotePath, shQuote } from '../../agent/remote/paths.js'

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

/** Spec IO over one remote conversation's workspace. */
export function remoteSpecIo(primitives: RemotePrimitives, root: string): SpecIo {
  const inside = (path: string): string => {
    const resolved = resolveRemotePath([root], path)
    if (!resolved.ok) throw new Error(`spec 路径越出远端工作区：${path}（${resolved.reason}）`)
    return resolved.path
  }

  return {
    join: (...parts) => posix.join(...parts),
    dirname: (path) => posix.dirname(path),
    read: async (path) => primitives.readFile(inside(path)),
    write: async (path, text) => {
      await primitives.writeFile(inside(path), text, { mkdir: true })
    },
    mkdir: async (path) => {
      const dir = inside(path)
      const result = await primitives.exec(`mkdir -p -- ${shQuote(dir)}`, { cwd: root })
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

import { isAbsoluteFsPath, joinFsPath, parentFsPath, trimTrailingSep } from '../lib/fs-path'
import { isTauriRuntime } from './isTauri'
import { getLastBrowseDir } from './pick-directory'

export type FsEntry = {
  name: string
  path: string
  isDir: boolean
}

const DEMO_TREE: Record<string, FsEntry[]> = {
  '/home/me': [
    { name: 'app', path: '/home/me/app', isDir: true },
    { name: 'projects', path: '/home/me/projects', isDir: true },
    { name: 'notes.txt', path: '/home/me/notes.txt', isDir: false },
  ],
  '/home/me/projects': [
    { name: 'web-agent', path: '/home/me/projects/web-agent', isDir: true },
    { name: 'demo', path: '/home/me/projects/demo', isDir: true },
  ],
  '/home/me/app': [{ name: 'src', path: '/home/me/app/src', isDir: true }],
  '/home/me/projects/web-agent': [
    { name: 'desktop', path: '/home/me/projects/web-agent/desktop', isDir: true },
    { name: 'package.json', path: '/home/me/projects/web-agent/package.json', isDir: false },
  ],
  '/home/me/projects/demo': [],
  '/home/me/app/src': [],
  '/home/me/projects/web-agent/desktop': [],
}

async function invokeFs<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<T>(cmd, args)
}

export async function getHomeDir(): Promise<string> {
  if (isTauriRuntime()) {
    try {
      return await invokeFs<string>('fs_home_dir')
    } catch {
      /* fall through */
    }
  }
  return '/home/me'
}

export async function resolveStartDir(preferred?: string): Promise<string> {
  const candidate = preferred?.trim() || getLastBrowseDir()
  // Windows drive paths and UNC paths are absolute too; the old `/`-only test
  // silently threw them away and started at the home directory.
  if (candidate && isAbsoluteFsPath(candidate)) return trimTrailingSep(candidate)
  return getHomeDir()
}

export async function listDirectory(path: string): Promise<FsEntry[]> {
  // Empty means "home" to the Rust side, which is the only sensible start on
  // Windows (`/` has no drive there).
  const target = path.trim()
  if (isTauriRuntime()) {
    return invokeFs<FsEntry[]>('fs_list_dir', { path: target })
  }
  return DEMO_TREE[trimTrailingSep(target || '/') || '/'] ?? []
}

export function parentDir(path: string): string | null {
  return parentFsPath(path)
}

export function joinPath(base: string, name: string): string {
  return joinFsPath(base, name)
}

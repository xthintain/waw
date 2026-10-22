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
  if (candidate.startsWith('/')) return candidate.replace(/\/+$/, '') || '/'
  return getHomeDir()
}

export async function listDirectory(path: string): Promise<FsEntry[]> {
  const target = path.trim() || '/'
  if (isTauriRuntime()) {
    return invokeFs<FsEntry[]>('fs_list_dir', { path: target })
  }
  return DEMO_TREE[target.replace(/\/+$/, '') || '/'] ?? []
}

export function parentDir(path: string): string | null {
  const trimmed = path.replace(/\/+$/, '') || '/'
  if (trimmed === '/') return null
  const idx = trimmed.lastIndexOf('/')
  if (idx <= 0) return '/'
  return trimmed.slice(0, idx)
}

export function joinPath(base: string, name: string): string {
  if (base === '/') return `/${name}`
  return `${base.replace(/\/+$/, '')}/${name}`
}

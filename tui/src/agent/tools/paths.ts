// 复制自 agent-service@8cce5c34 business/workspaces/resolve-execution-roots.ts（fork）。
// 剪除：multiWorkspaceEnabled / WorkspaceProjectRoots / resolveExecutionRoots
// （TUI v1 单根工作区，只留路径围栏判定纯函数）。
import { isAbsolute, normalize, relative, resolve } from 'node:path'
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('resolve-execution-roots', 'sys', 'basic')

export function normalizeRootPath(raw: string): string {
  return normalize(resolve(raw.trim()))
}

export function isPathInsideRoot(root: string, candidate: string): boolean {
  // 用 path.relative 判定：win32 下自动处理反斜杠与大小写不敏感，避免硬编码 '/'
  // 前缀拼接导致 Windows 子路径误判 outside（Linux '/' 路径行为不变）。
  const rel = relative(root, candidate)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** candidate 是否落在任一 writable root 内 */
export function isPathInsideAnyRoot(roots: string[], candidate: string): boolean {
  const c = normalizeRootPath(candidate)
  return roots.some((root) => isPathInsideRoot(normalizeRootPath(root), c))
}

export function resolvePathAgainstRoots(
  roots: string[],
  primaryRoot: string,
  raw: string,
): { ok: true; path: string } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: 'path required' }
  const base = normalizeRootPath(primaryRoot)
  const resolved = isAbsolute(trimmed)
    ? normalizeRootPath(trimmed)
    : normalizeRootPath(resolve(base, trimmed))
  const normalizedRoots = roots.map(normalizeRootPath)
  if (!isPathInsideAnyRoot(normalizedRoots, resolved)) {
    const error = `path outside writable roots: ${resolved} (roots=${normalizedRoots.join(',')})`
    log.debug({ err: error }, 'resolve path outside roots')
    return {
      ok: false,
      error,
    }
  }
  return { ok: true, path: resolved }
}

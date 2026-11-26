// 解析会话执行围栏：primary（默认 cwd/配置发现）+ writableRoots（shell/fs）。
import { isAbsolute, normalize, relative, resolve, sep } from 'node:path'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('resolve-execution-roots', 'sys', 'basic')

export type WorkspaceProjectRoots = {
  id: string
  name: string
  primaryRoot: string
  extraRoots: string[]
  remoteTargetId?: string
}

export type ExecutionRoots = {
  primaryRoot: string
  writableRoots: string[]
  workspaceId?: string
  workspaceName?: string
  /** 会话或 Project 解析后的远程目标 id */
  remoteTargetId?: string
}

export function multiWorkspaceEnabled(): boolean {
  return process.env.WAW_MULTI_WORKSPACE !== '0'
}

export function normalizeRootPath(raw: string): string {
  return normalize(resolve(raw.trim()))
}

export function isPathInsideRoot(root: string, candidate: string): boolean {
  // 用 path.relative 判定：win32 下自动处理反斜杠与大小写不敏感，避免硬编码 '/'
  // 前缀拼接导致 Windows 子路径误判 outside（Linux '/' 路径行为不变）。
  // `..foo` 这类同名字段不是上跳，必须只认 `..` 或 `..` + 分隔符。
  const rel = relative(root, candidate)
  if (rel === '') return true
  if (isAbsolute(rel)) return false
  return rel !== '..' && !rel.startsWith(`..${sep}`)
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

export function resolveExecutionRoots(input: {
  enabled: boolean
  globalRoot: string
  project?: WorkspaceProjectRoots | null
  sessionRemoteTargetId?: string | null
}): ExecutionRoots {
  const globalRoot = normalizeRootPath(input.globalRoot)
  if (!input.enabled || !input.project) {
    const roots: ExecutionRoots = {
      primaryRoot: globalRoot,
      writableRoots: [globalRoot],
      remoteTargetId: input.sessionRemoteTargetId?.trim() || undefined,
    }
    log.debug({ primaryRoot: roots.primaryRoot }, 'execution roots resolved (global)')
    return roots
  }
  const primary = normalizeRootPath(input.project.primaryRoot)
  const extras = (input.project.extraRoots ?? [])
    .map((r) => normalizeRootPath(r))
    .filter((r) => r && r !== primary)
  const writableRoots = [...new Set([primary, ...extras])]
  const remoteTargetId =
    input.sessionRemoteTargetId?.trim() || input.project.remoteTargetId?.trim() || undefined
  const roots: ExecutionRoots = {
    primaryRoot: primary,
    writableRoots,
    workspaceId: input.project.id,
    workspaceName: input.project.name,
    remoteTargetId,
  }
  log.debug(
    { primaryRoot: roots.primaryRoot, writableRoots: roots.writableRoots },
    'execution roots resolved (project)',
  )
  return roots
}

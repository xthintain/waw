// 解析会话执行围栏：primary（默认 cwd/配置发现）+ writableRoots（shell/fs）。
import { isAbsolute, normalize, resolve } from 'node:path'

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
  const r = root.endsWith('/') ? root : `${root}/`
  return candidate === root || candidate.startsWith(r)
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
    return {
      ok: false,
      error: `path outside writable roots: ${resolved} (roots=${normalizedRoots.join(',')})`,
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
    return {
      primaryRoot: globalRoot,
      writableRoots: [globalRoot],
      remoteTargetId: input.sessionRemoteTargetId?.trim() || undefined,
    }
  }
  const primary = normalizeRootPath(input.project.primaryRoot)
  const extras = (input.project.extraRoots ?? [])
    .map((r) => normalizeRootPath(r))
    .filter((r) => r && r !== primary)
  const writableRoots = [...new Set([primary, ...extras])]
  const remoteTargetId =
    input.sessionRemoteTargetId?.trim() || input.project.remoteTargetId?.trim() || undefined
  return {
    primaryRoot: primary,
    writableRoots,
    workspaceId: input.project.id,
    workspaceName: input.project.name,
    remoteTargetId,
  }
}

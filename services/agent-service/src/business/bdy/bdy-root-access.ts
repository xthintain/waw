// 工程树 root 归属校验：客户端提供的 host 路径必须落在认证用户已授权的
// workspace 根内（经 realpath 规范化，阻断 `..`、跨用户路径与 symlink 逃逸）。
import { promises as fsp } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { isPathInsideRoot } from '../workspaces/resolve-execution-roots'
import type { WorkspaceProjectsStore } from '../workspaces/workspace-projects.store'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'

export type BdyRootAccessErrorKind = 'bad_request' | 'forbidden'

/** controller 按 kind 映射为 400 / 403。 */
export class BdyRootAccessError extends Error {
  constructor(
    message: string,
    readonly kind: BdyRootAccessErrorKind,
  ) {
    super(message)
    this.name = 'BdyRootAccessError'
  }
}

/** 是否有 `..` 上跳段（拒绝客户端原始路径里的路径穿越写法）。 */
export function hasParentTraversalSegment(raw: string): boolean {
  return raw.split(/[\\/]+/).some((segment) => segment === '..')
}

/**
 * 规范化到真实路径：解析已存在的符号链接/挂载别名；末尾尚不存在的段
 * 拼接到最近存在祖先的 realpath 上（非存在的后缀本身不可能是 symlink）。
 */
export async function canonicalizeRealPath(rawPath: string): Promise<string> {
  const normalized = normalize(resolve(rawPath))
  const missing: string[] = []
  let current = normalized
  for (;;) {
    try {
      const real = await fsp.realpath(current)
      return missing.length ? normalize(join(real, ...missing.reverse())) : real
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err
      const parent = dirname(current)
      if (parent === current) return normalized
      missing.push(basename(current))
      current = parent
    }
  }
}

export async function resolveAuthorizedBdyRoot(input: {
  userId: string | undefined
  rawRoot: unknown
  projects: WorkspaceProjectsStore
  settings: WorkspaceSettingsService
}): Promise<string> {
  const userId = input.userId?.trim()
  if (!userId) {
    throw new BdyRootAccessError('authentication required', 'forbidden')
  }
  if (typeof input.rawRoot !== 'string' || !input.rawRoot.trim()) {
    throw new BdyRootAccessError('root is required', 'bad_request')
  }
  const rawRoot = input.rawRoot.trim()
  if (rawRoot.includes('\0')) {
    throw new BdyRootAccessError('root contains invalid characters', 'bad_request')
  }
  if (!isAbsolute(rawRoot)) {
    throw new BdyRootAccessError('root must be an absolute path', 'bad_request')
  }
  if (hasParentTraversalSegment(rawRoot)) {
    throw new BdyRootAccessError('root must not contain ".." segments', 'bad_request')
  }

  let candidate: string
  try {
    candidate = await canonicalizeRealPath(rawRoot)
  } catch {
    throw new BdyRootAccessError('root cannot be resolved', 'bad_request')
  }

  const allowedRoots = new Set<string>()
  try {
    const settings = await input.settings.get()
    if (settings.workspaceRoot?.trim()) allowedRoots.add(settings.workspaceRoot)
  } catch {
    // 设置不可读时仍按项目归属判断，不放宽
  }
  const projects = await input.projects.list(userId, { includeArchived: true })
  for (const project of projects) {
    if (project.primaryRoot?.trim()) allowedRoots.add(project.primaryRoot)
    for (const extra of project.extraRoots ?? []) {
      if (extra?.trim()) allowedRoots.add(extra)
    }
  }

  const canonicalAllowed: string[] = []
  for (const rawAllowed of allowedRoots) {
    if (!isAbsolute(rawAllowed) || hasParentTraversalSegment(rawAllowed)) continue
    try {
      canonicalAllowed.push(await canonicalizeRealPath(rawAllowed))
    } catch {
      // 忽略无法解析的授权根
    }
  }
  if (!canonicalAllowed.some((root) => isPathInsideRoot(root, candidate))) {
    throw new BdyRootAccessError('root is outside the authenticated user workspaces', 'forbidden')
  }

  try {
    const stat = await fsp.stat(candidate)
    if (!stat.isDirectory()) {
      throw new BdyRootAccessError('root must be a directory', 'bad_request')
    }
  } catch (err) {
    if (err instanceof BdyRootAccessError) throw err
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      throw new BdyRootAccessError('root is not accessible', 'bad_request')
    }
  }
  return candidate
}

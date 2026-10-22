// 首次列表时：确保默认 Project，并把未归属会话挂靠上去。
import type { WorkspaceProject } from '@desktop/shared-types'
import type { SessionStore } from '@desktop/session/session-store'
import type { WorkspaceProjectsStore } from './workspace-projects.store'
import { multiWorkspaceEnabled, normalizeRootPath } from './resolve-execution-roots'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('bootstrap-default-workspace', 'db', 'basic')

export const DEFAULT_WORKSPACE_NAME = '默认工作区'

export interface BootstrapDefaultWorkspaceResult {
  project: WorkspaceProject | null
  created: boolean
  attached: number
  skipped: boolean
}

export async function bootstrapDefaultWorkspace(opts: {
  userId: string
  defaultRoot: string
  projects: WorkspaceProjectsStore
  sessions: SessionStore
}): Promise<BootstrapDefaultWorkspaceResult> {
  log.info(
    { userId: opts.userId, defaultRoot: opts.defaultRoot },
    'bootstrap default workspace start',
  )
  if (!multiWorkspaceEnabled()) {
    log.debug(
      { userId: opts.userId },
      'bootstrap default workspace skipped (multi-workspace disabled)',
    )
    return { project: null, created: false, attached: 0, skipped: true }
  }

  const primaryRoot = normalizeRootPath(opts.defaultRoot)
  if (!primaryRoot) {
    log.debug({ userId: opts.userId }, 'bootstrap default workspace skipped (no root)')
    return { project: null, created: false, attached: 0, skipped: true }
  }

  const list = await opts.projects.list(opts.userId)
  let project =
    list.find((p) => !p.archived && p.name === DEFAULT_WORKSPACE_NAME) ??
    list.find((p) => !p.archived)
  let created = false
  if (!project) {
    project = await opts.projects.create(opts.userId, {
      name: DEFAULT_WORKSPACE_NAME,
      primaryRoot,
    })
    created = true
  }

  if (!opts.sessions.updateSessionMeta) {
    log.info(
      { userId: opts.userId, projectId: project.id, created, attached: 0 },
      'bootstrap default workspace done',
    )
    return { project, created, attached: 0, skipped: false }
  }

  const knownIds = new Set(
    (created ? [project, ...list] : list).filter((p) => !p.archived).map((p) => p.id),
  )
  knownIds.add(project.id)

  const sessions = await opts.sessions.list(opts.userId, { includeArchived: true })
  let attached = 0
  for (const s of sessions) {
    // 无归属，或挂在已删除/不可见 Project 上 → 挂到默认根
    if (s.workspaceId && knownIds.has(s.workspaceId)) continue
    const updated = await opts.sessions.updateSessionMeta(opts.userId, s.id, {
      workspaceId: project.id,
    })
    if (updated?.workspaceId === project.id) attached += 1
  }

  log.info(
    { userId: opts.userId, projectId: project.id, created, attached },
    'bootstrap default workspace done',
  )
  return { project, created, attached, skipped: false }
}

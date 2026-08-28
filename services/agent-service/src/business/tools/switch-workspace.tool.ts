// switch_workspace：多工作区下改 Project primary 或迁移会话；flag 关闭时回退全局 settings。均须 HITL。
import { existsSync, statSync } from 'node:fs'
import { normalize, resolve } from 'node:path'
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import {
  WORKSPACE_SWITCH_APPROVAL_REQUIRED,
  type WorkspaceSwitchApprovalRequiredPayload,
  type WorkspaceSwitchMode,
} from '../settings/workspace-switch-policy'
import type { SessionStore } from '../session-store'
import type { WorkspaceProjectsStore } from '../workspaces/workspace-projects.store'
import { multiWorkspaceEnabled } from '../workspaces/resolve-execution-roots'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('workspace-switch', 'tool', 'basic')

export const switchWorkspaceTool: ToolDefinition = {
  name: 'workspace::switch',
  description:
    '切换执行工作区（须 HITL）。多工作区开启时：传 path 更换当前会话所属 Project 的 primaryRoot；传 workspaceId 把当前会话移到另一 Project。禁止只改全局 settings。多工作区关闭时：path 永久改全局 workspaceRoot。目标 path 须为已存在目录。',
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description:
          '新的 primary / 全局根目录（绝对路径，或相对当前 primary/全局根）。与 workspaceId 二选一（改 primary 时用）。',
      },
      workspaceId: {
        type: 'string',
        description: '目标工作区 Project id：把当前会话迁入该 Project（与 path 二选一）。',
      },
      reason: {
        type: 'string',
        description: '切换原因（可选，会展示在授权弹窗中）',
      },
    },
    required: [],
  },
  usage:
    '切换执行工作区（须 HITL）。path 改当前 Project primaryRoot；workspaceId 迁移会话到另一 Project。目标路径须为已存在目录。',
  source: 'builtin',
}

export interface SwitchWorkspaceDeps {
  settings: WorkspaceSettingsService
  projects?: WorkspaceProjectsStore
  sessions?: SessionStore
}

function normalizeTarget(raw: string, currentRoot: string): string {
  const trimmed = raw.trim()
  const abs = resolve(
    trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)
      ? trimmed
      : resolve(currentRoot, trimmed),
  )
  return normalize(abs)
}

function validateDirectory(target: string): string | null {
  if (!existsSync(target)) {
    return `path does not exist: ${target}`
  }
  try {
    if (!statSync(target).isDirectory()) {
      return `path is not a directory: ${target}`
    }
  } catch (err) {
    return `cannot access path: ${target} (${err instanceof Error ? err.message : String(err)})`
  }
  return null
}

function approvalRequiredResult(
  payload: Omit<WorkspaceSwitchApprovalRequiredPayload, typeof WORKSPACE_SWITCH_APPROVAL_REQUIRED>,
): CallToolResult {
  const full: WorkspaceSwitchApprovalRequiredPayload = {
    [WORKSPACE_SWITCH_APPROVAL_REQUIRED]: true,
    ...payload,
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(full) }],
    isError: false,
  }
}

function okJson(body: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(body, null, 2) }],
    isError: false,
  }
}

function errText(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

export function createSwitchWorkspaceHandler(deps: SwitchWorkspaceDeps): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    log.info(
      {
        requestId,
        event: 'workspace.switch.start',
        path: args.path ?? undefined,
        workspaceId: args.workspaceId ?? undefined,
      },
      'workspace::switch start',
    )
    const t0 = Date.now()
    const pathRaw = String(args.path ?? '').trim()
    const targetWorkspaceId =
      typeof args.workspaceId === 'string' && args.workspaceId.trim() ? args.workspaceId.trim() : ''
    const reason =
      typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : undefined

    if (!pathRaw && !targetWorkspaceId) {
      log.warn(
        { requestId, event: 'workspace.switch.failed', ms: Date.now() - t0, reason: 'no args' },
        'workspace::switch missing args',
      )
      return errText('path or workspaceId is required')
    }
    if (pathRaw && targetWorkspaceId) {
      log.warn(
        { requestId, event: 'workspace.switch.failed', ms: Date.now() - t0, reason: 'both args' },
        'workspace::switch both path and workspaceId',
      )
      return errText('provide either path or workspaceId, not both')
    }

    const multi =
      multiWorkspaceEnabled() &&
      Boolean(deps.projects) &&
      Boolean(deps.sessions) &&
      Boolean(ctx.userId)

    if (multi && deps.projects && deps.sessions && ctx.userId) {
      const userId = ctx.userId
      const sessionId = ctx.sessionId
      if (!sessionId) {
        log.warn(
          {
            requestId,
            event: 'workspace.switch.failed',
            ms: Date.now() - t0,
            reason: 'no sessionId',
          },
          'workspace::switch sessionId missing',
        )
        return errText('sessionId missing in tool context')
      }
      const session = await deps.sessions.get(userId, sessionId)
      if (!session) {
        log.warn(
          {
            requestId,
            event: 'workspace.switch.failed',
            ms: Date.now() - t0,
            reason: 'session not found',
          },
          'workspace::switch session not found',
        )
        return errText('session not found')
      }

      if (targetWorkspaceId) {
        const r = await handleMoveSession({
          deps,
          userId,
          sessionId,
          sessionWorkspaceId: session.workspaceId,
          targetWorkspaceId,
          reason,
          approved: Boolean(ctx.workspaceSwitchApproved),
        })
        log.info(
          {
            requestId,
            event: 'workspace.switch.done',
            ms: Date.now() - t0,
            isError: Boolean(r.isError),
          },
          'workspace::switch done',
        )
        return r
      }

      const r = await handleSetPrimary({
        deps,
        userId,
        sessionWorkspaceId: session.workspaceId,
        pathRaw,
        reason,
        approved: Boolean(ctx.workspaceSwitchApproved),
      })
      log.info(
        {
          requestId,
          event: 'workspace.switch.done',
          ms: Date.now() - t0,
          isError: Boolean(r.isError),
        },
        'workspace::switch done',
      )
      return r
    }

    // Flag 关闭或依赖不全：回退全局 settings
    if (targetWorkspaceId) {
      log.warn(
        {
          requestId,
          event: 'workspace.switch.failed',
          ms: Date.now() - t0,
          reason: 'workspaceId without multi',
        },
        'workspace::switch workspaceId requires multi mode',
      )
      return errText('workspaceId requires multi-workspace mode (WAW_MULTI_WORKSPACE)')
    }
    const r = await handleSetGlobal({
      settings: deps.settings,
      pathRaw,
      reason,
      approved: Boolean(ctx.workspaceSwitchApproved),
    })
    log.info(
      {
        requestId,
        event: 'workspace.switch.done',
        ms: Date.now() - t0,
        isError: Boolean(r.isError),
      },
      'workspace::switch done',
    )
    return r
  }
}

async function handleMoveSession(opts: {
  deps: SwitchWorkspaceDeps
  userId: string
  sessionId: string
  sessionWorkspaceId?: string
  targetWorkspaceId: string
  reason?: string
  approved: boolean
}): Promise<CallToolResult> {
  const { deps, userId, sessionId, targetWorkspaceId, reason, approved } = opts
  const target = await deps.projects!.get(userId, targetWorkspaceId)
  if (!target || target.archived) {
    return errText(`target workspace not found: ${targetWorkspaceId}`)
  }

  const fromId = opts.sessionWorkspaceId
  if (fromId === target.id) {
    return okJson({
      unchanged: true,
      mode: 'move_session' satisfies WorkspaceSwitchMode,
      workspaceId: target.id,
      workspaceName: target.name,
    })
  }

  const fromProject = fromId ? await deps.projects!.get(userId, fromId) : undefined
  const fromLabel = fromProject?.name ?? (fromId ? fromId : '（未归属）')

  if (!approved) {
    return approvalRequiredResult({
      mode: 'move_session',
      from: fromLabel,
      to: target.name,
      ...(reason ? { reason } : {}),
      ...(fromId ? { workspaceId: fromId } : {}),
      ...(fromProject ? { workspaceName: fromProject.name } : {}),
      targetWorkspaceId: target.id,
      targetWorkspaceName: target.name,
    })
  }

  if (!deps.sessions!.updateSessionMeta) {
    return errText('session meta update not supported')
  }
  const updated = await deps.sessions!.updateSessionMeta(userId, sessionId, {
    workspaceId: target.id,
  })
  if (!updated) {
    return errText('failed to move session')
  }

  return okJson({
    mode: 'move_session',
    previousWorkspaceId: fromId ?? null,
    workspaceId: target.id,
    workspaceName: target.name,
    primaryRoot: target.primaryRoot,
    approved: true,
    ...(reason ? { reason } : {}),
  })
}

async function handleSetPrimary(opts: {
  deps: SwitchWorkspaceDeps
  userId: string
  sessionWorkspaceId?: string
  pathRaw: string
  reason?: string
  approved: boolean
}): Promise<CallToolResult> {
  const { deps, userId, pathRaw, reason, approved } = opts
  if (!opts.sessionWorkspaceId) {
    return errText(
      '会话未归属工作区；请先在侧栏创建/选择工作区，或用 workspaceId 将本会话移入某 Project',
    )
  }
  const project = await deps.projects!.get(userId, opts.sessionWorkspaceId)
  if (!project || project.archived) {
    return errText('workspace project not found for session')
  }

  const from = project.primaryRoot
  const to = normalizeTarget(pathRaw, from)
  if (to === normalize(resolve(from))) {
    return okJson({
      unchanged: true,
      mode: 'set_primary' satisfies WorkspaceSwitchMode,
      workspaceId: project.id,
      primaryRoot: from,
    })
  }

  const invalid = validateDirectory(to)
  if (invalid) {
    return errText(invalid)
  }

  if (!approved) {
    return approvalRequiredResult({
      mode: 'set_primary',
      from,
      to,
      ...(reason ? { reason } : {}),
      workspaceId: project.id,
      workspaceName: project.name,
    })
  }

  const next = await deps.projects!.update(userId, project.id, { primaryRoot: to })
  if (!next) {
    return errText('failed to update workspace primaryRoot')
  }

  return okJson({
    mode: 'set_primary',
    workspaceId: next.id,
    workspaceName: next.name,
    previous: from,
    primaryRoot: next.primaryRoot,
    writableRoots: [next.primaryRoot, ...next.extraRoots],
    approved: true,
    ...(reason ? { reason } : {}),
  })
}

async function handleSetGlobal(opts: {
  settings: WorkspaceSettingsService
  pathRaw: string
  reason?: string
  approved: boolean
}): Promise<CallToolResult> {
  const cur = await opts.settings.get()
  const from = cur.workspaceRoot
  const to = normalizeTarget(opts.pathRaw, from)

  if (to === normalize(resolve(from))) {
    return okJson({
      unchanged: true,
      mode: 'set_global' satisfies WorkspaceSwitchMode,
      workspaceRoot: from,
    })
  }

  const invalid = validateDirectory(to)
  if (invalid) {
    return errText(invalid)
  }

  if (!opts.approved) {
    return approvalRequiredResult({
      mode: 'set_global',
      from,
      to,
      ...(opts.reason ? { reason: opts.reason } : {}),
    })
  }

  const next = await opts.settings.update({ workspaceRoot: to })
  return okJson({
    mode: 'set_global',
    previous: from,
    workspaceRoot: next.workspaceRoot,
    updatedAt: next.updatedAt,
    approved: true,
    ...(opts.reason ? { reason: opts.reason } : {}),
  })
}

export function registerSwitchWorkspaceTool(
  registry: ToolRegistry,
  deps: SwitchWorkspaceDeps | WorkspaceSettingsService,
): void {
  const finalDeps: SwitchWorkspaceDeps =
    deps && typeof deps === 'object' && 'settings' in deps
      ? deps
      : { settings: deps as WorkspaceSettingsService }

  registry.register(
    {
      ...switchWorkspaceTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createSwitchWorkspaceHandler(finalDeps),
  )
}

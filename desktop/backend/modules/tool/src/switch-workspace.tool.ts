// switch_workspace：多工作区下按 path 查/建工作区并迁入会话（工作区名由模型填写），或按 workspaceId 回迁；
// flag 关闭时回退全局 settings。均须 HITL。
import { existsSync, statSync } from 'node:fs'
import { basename, normalize, resolve } from 'node:path'
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import {
  WORKSPACE_SWITCH_APPROVAL_REQUIRED,
  type WorkspaceSwitchApprovalRequiredPayload,
  type WorkspaceSwitchMode,
} from '@desktop/settings/workspace-switch-policy'
import type { SessionStore } from '@desktop/session/session-store'
import type { WorkspaceProjectsStore } from '@desktop/workspace/workspace-projects.store'
import { multiWorkspaceEnabled } from '@desktop/workspace/resolve-execution-roots'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('workspace-switch', 'tool', 'basic')

export const switchWorkspaceTool: ToolDefinition = {
  name: 'workspace::switch',
  description:
    '切换执行工作区（须 HITL）。传 path：在当前用户工作区中按规范化绝对路径查找，已存在同 primaryRoot 的工作区则把本会话迁入，否则用 workspaceName（缺省取路径 basename）新建工作区并迁入，同时该工作区成为新执行根；传 workspaceId：把本会话迁回指定工作区（同一份对话历史，不复制记录）。禁止只改全局 settings。多工作区关闭时：path 永久改全局 workspaceRoot。目标 path 须为已存在目录。',
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description:
          '目标根目录（绝对路径，或相对当前 primary/全局根）。命中既有工作区 primaryRoot 则复用；否则新建工作区并迁入（与 workspaceId 二选一）。',
      },
      workspaceName: {
        type: 'string',
        description:
          '可选。新建工作区的显示名；缺省取 path 的 basename。仅在新建时生效（命中既有工作区时忽略）。',
      },
      workspaceId: {
        type: 'string',
        description:
          '目标工作区 Project id：把当前会话迁入该 Project（回迁到之前的工作区；与 path 二选一）。',
      },
      reason: {
        type: 'string',
        description: '切换原因（可选，会展示在授权弹窗中）',
      },
    },
    required: [],
  },
  usage:
    '切换执行工作区（须 HITL）。path 按查/建/迁切换（可带 workspaceName 命名新工作区）；workspaceId 回迁到已有工作区。目标路径须为已存在目录。',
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

function inferNameFromPath(target: string, fallback: string): string {
  const name = basename(normalize(target)).trim()
  return name && name !== '/' ? name : fallback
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
    const workspaceNameRaw =
      typeof args.workspaceName === 'string' && args.workspaceName.trim()
        ? args.workspaceName.trim()
        : ''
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

      const r = await handlePathMove({
        deps,
        userId,
        sessionId,
        sessionWorkspaceId: session.workspaceId,
        pathRaw,
        workspaceName: workspaceNameRaw,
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

/** path 分支：按规范化绝对路径查既有工作区 → 复用；否则用 workspaceName（缺省 basename）新建 → 迁入会话。 */
async function handlePathMove(opts: {
  deps: SwitchWorkspaceDeps
  userId: string
  sessionId: string
  sessionWorkspaceId?: string
  pathRaw: string
  workspaceName?: string
  reason?: string
  approved: boolean
}): Promise<CallToolResult> {
  const { deps, userId, sessionId, pathRaw, reason, approved } = opts

  // 相对当前 primary 解析；无归属时相对全局根
  const currentRoot = opts.sessionWorkspaceId
    ? (await deps.projects!.get(userId, opts.sessionWorkspaceId))?.primaryRoot
    : (await deps.settings.get()).workspaceRoot
  if (!currentRoot) {
    return errText('无法确定当前执行根（会话未归属且无全局根）')
  }

  const to = normalizeTarget(pathRaw, currentRoot)
  const invalid = validateDirectory(to)
  if (invalid) return errText(invalid)

  // 1) 命中既有工作区（同 primaryRoot）→ 复用，不新建
  const all = await deps.projects!.list(userId, { includeArchived: true })
  const existing = all.find((p) => normalizeTarget(p.primaryRoot, p.primaryRoot) === to)
  const fromProject = opts.sessionWorkspaceId
    ? await deps.projects!.get(userId, opts.sessionWorkspaceId)
    : undefined
  const fromLabel =
    fromProject?.name ?? (opts.sessionWorkspaceId ? opts.sessionWorkspaceId : '（未归属）')

  if (existing) {
    if (existing.id === opts.sessionWorkspaceId) {
      return okJson({
        unchanged: true,
        mode: 'move_workspace' satisfies WorkspaceSwitchMode,
        workspaceId: existing.id,
        workspaceName: existing.name,
        primaryRoot: existing.primaryRoot,
      })
    }
    if (!approved) {
      return approvalRequiredResult({
        mode: 'move_workspace',
        from: fromLabel,
        to,
        ...(reason ? { reason } : {}),
        ...(fromProject ? { workspaceId: fromProject.id, workspaceName: fromProject.name } : {}),
        targetWorkspaceId: existing.id,
        targetWorkspaceName: existing.name,
      })
    }
    if (!deps.sessions!.updateSessionMeta) return errText('session meta update not supported')
    const updated = await deps.sessions!.updateSessionMeta(userId, sessionId, {
      workspaceId: existing.id,
    })
    if (!updated) return errText('failed to move session')
    return okJson({
      mode: 'move_workspace',
      previousWorkspaceId: opts.sessionWorkspaceId ?? null,
      workspaceId: existing.id,
      workspaceName: existing.name,
      primaryRoot: existing.primaryRoot,
      reused: true,
      approved: true,
      ...(reason ? { reason } : {}),
    })
  }

  // 2) 未命中 → 新建工作区（名称：workspaceName ?? basename）
  const name = opts.workspaceName?.trim() || inferNameFromPath(to, '未命名工作区')
  if (!approved) {
    return approvalRequiredResult({
      mode: 'move_workspace',
      from: fromLabel,
      to,
      ...(reason ? { reason } : {}),
      ...(fromProject ? { workspaceId: fromProject.id, workspaceName: fromProject.name } : {}),
      targetWorkspaceName: name,
    })
  }
  if (!deps.sessions!.updateSessionMeta) return errText('session meta update not supported')
  const created = await deps.projects!.create(userId, {
    name,
    primaryRoot: to,
  })
  const updated = await deps.sessions!.updateSessionMeta(userId, sessionId, {
    workspaceId: created.id,
  })
  if (!updated) return errText('failed to move session')
  return okJson({
    mode: 'move_workspace',
    previousWorkspaceId: opts.sessionWorkspaceId ?? null,
    workspaceId: created.id,
    workspaceName: created.name,
    primaryRoot: created.primaryRoot,
    created: true,
    approved: true,
    ...(reason ? { reason } : {}),
  })
}

/** workspaceId 分支：把会话迁到指定工作区（回迁）。 */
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

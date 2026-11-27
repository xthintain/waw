// 工具「先返回审批标记 → HITL 弹窗 → 带 flag 重试」的检测表。
// 新增同类审批工具时只在此表追加，勿在 AgentRunner 再堆 if。
import type { CallToolResult, PendingHitl } from '@waw/shared-types'
import { PLAN_HITL_TIMEOUT_MS } from '@waw/shared-types'
import {
  isShellApprovalRequiredPayload,
  type ShellApprovalRequiredPayload,
} from '../business/settings/shell-policy'
import {
  isWorkspaceSwitchApprovalRequiredPayload,
  type WorkspaceSwitchApprovalRequiredPayload,
} from '../business/settings/workspace-switch-policy'
import {
  isPlanApprovalRequiredPayload,
  type PlanApprovalRequiredPayload,
} from '../business/plans/plan-approval-policy'
import type { ToolContext } from '../business/tools/surface/tool-registry'
import { layerLogger } from '../shared/logger'
import { shellKindHint } from '../shared/run-shell'

const log = layerLogger('tool-approval-hitl', 'run', 'basic')

export interface ToolApprovalRequest {
  hitl: PendingHitl
  retryCtx: Partial<ToolContext>
  denyText: string
}

type Gate = {
  /** '*' = the payload alone decides, whatever tool produced it (dynamic shell tools have arbitrary names). */
  tool: string
  match: (payload: unknown) => boolean
  build: (callId: string, payload: unknown) => ToolApprovalRequest
}

function shellGate(callId: string, approval: ShellApprovalRequiredPayload): ToolApprovalRequest {
  // POSIX 侧是 /bin/sh（见 business/tools/shell-exec.tool.ts 的同类说明）：审批
  // 弹窗要报真正会执行这条命令的 shell，写 bash 会让人按 bash 语义去判断风险；
  // Windows 同理，没装 PS7 时跑的是内置 5.1。
  const shellEnv = shellKindHint()
  const prompt = `Shell 命令命中黑名单「${approval.matchedRule}」（执行环境：${shellEnv}），是否允许越权执行？\n\n${approval.command}`
  return {
    hitl: {
      callId,
      prompt,
      kind: 'shell_approval',
      shell: { command: approval.command, matchedRule: approval.matchedRule },
    },
    retryCtx: { bypassShellBlacklist: true },
    denyText: `user denied shell command (blacklist: ${approval.matchedRule}): ${approval.command}`,
  }
}

function workspaceGate(
  callId: string,
  approval: WorkspaceSwitchApprovalRequiredPayload,
): ToolApprovalRequest {
  const mode = approval.mode ?? 'set_global'
  const headline =
    mode === 'move_workspace'
      ? '请求切换到指定根目录所在的工作区（不存在则新建并迁入会话）'
      : mode === 'move_session'
        ? '请求将会话移到另一工作区'
        : '请求永久切换全局工作区根目录'
  const prompt = `${headline}：\n${approval.from}\n→\n${approval.to}${
    approval.reason ? `\n\n原因：${approval.reason}` : ''
  }`
  return {
    hitl: {
      callId,
      prompt,
      kind: 'workspace_switch',
      workspace: {
        mode,
        from: approval.from,
        to: approval.to,
        ...(approval.reason ? { reason: approval.reason } : {}),
        ...(approval.workspaceId ? { workspaceId: approval.workspaceId } : {}),
        ...(approval.workspaceName ? { workspaceName: approval.workspaceName } : {}),
        ...(approval.targetWorkspaceId ? { targetWorkspaceId: approval.targetWorkspaceId } : {}),
        ...(approval.targetWorkspaceName
          ? { targetWorkspaceName: approval.targetWorkspaceName }
          : {}),
      },
    },
    retryCtx: { workspaceSwitchApproved: true },
    denyText: `user denied workspace switch (${mode}): ${approval.from} → ${approval.to}`,
  }
}

function planGate(callId: string, approval: PlanApprovalRequiredPayload): ToolApprovalRequest {
  const title = approval.title ? `「${approval.title}」` : ''
  const secs = Math.round(approval.timeoutMs / 1000)
  const actionLabel =
    approval.action === 'create'
      ? '创建计划'
      : approval.action === 'update_todo'
        ? '更新 TODO'
        : approval.action === 'delete_todo'
          ? '删除 TODO'
          : '清除 Plan'
  const prompt = `模型请求${actionLabel}${title}。是否允许？（${secs}s 无响应将默认同意）`
  return {
    hitl: {
      callId,
      prompt,
      kind: 'plan_approval',
      plan: {
        action: approval.action,
        planId: approval.planId,
        title: approval.title,
        timeoutMs: approval.timeoutMs || PLAN_HITL_TIMEOUT_MS,
      },
    },
    retryCtx: { planApproved: true },
    denyText: `user denied plan ${approval.action}`,
  }
}

const GATES: Gate[] = [
  {
    // 按 payload 认，不按工具名：shell::exec、sandbox::e2b 和 shell::register 注册的动态工具
    // 都从 evaluateShellCommand 拿这个标记，动态工具的名字是模型起的（'*' 才能覆盖）。
    // 标记只由过 shell 策略的工具产生，工具名绑定只会漏掉后面这些。
    tool: '*',
    match: isShellApprovalRequiredPayload,
    build: (callId, payload) => shellGate(callId, payload as ShellApprovalRequiredPayload),
  },
  {
    tool: 'workspace::switch',
    match: isWorkspaceSwitchApprovalRequiredPayload,
    build: (callId, payload) =>
      workspaceGate(callId, payload as WorkspaceSwitchApprovalRequiredPayload),
  },
  {
    // 仅 plan_create 需要用户确认；todo 的 update/delete/clear 由 plan.tools 直接执行，不走 HITL
    tool: 'cmd::plan::create',
    match: isPlanApprovalRequiredPayload,
    build: (callId, payload) => planGate(callId, payload as PlanApprovalRequiredPayload),
  },
]

export function detectToolApproval(
  tool: string,
  callId: string,
  payload: unknown,
): ToolApprovalRequest | null {
  const gate = GATES.find((g) => (g.tool === '*' || g.tool === tool) && g.match(payload))
  if (gate) {
    log.info({ tool, callId, event: 'approval.detected' }, 'tool approval gate matched')
  }
  return gate ? gate.build(callId, payload) : null
}

export function deniedApprovalResult(denyText: string): CallToolResult {
  return {
    content: [{ type: 'text', text: denyText }],
    isError: true,
  }
}

// shell_exec：在本机 shell 执行命令（超时/输出截断/可中断），受工作区 Shell 策略约束。
// 黑名单命中时不直接硬拒绝：返回结构化「需审批」标记，由 AgentRunner 走 HITL 弹窗征得同意后再带 bypass 重试。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import { runShell } from '../../shared/run-shell'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import {
  SHELL_APPROVAL_REQUIRED,
  type ShellApprovalRequiredPayload,
} from '../settings/shell-policy'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'

export const shellExecTool: ToolDefinition = {
  name: 'shell_exec',
  description:
    '在本机 shell 执行命令并返回 stdout/stderr/exitCode。适合 git、文件操作、调用 CLI。长时间任务请设合理 timeoutMs。受工作区 Shell 黑白名单与路径策略约束；命中黑名单时会向操作员弹窗请求越权批准。',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的 shell 命令' },
      cwd: { type: 'string', description: '工作目录（可选；须在 workspaceRoot 内）' },
      timeoutMs: { type: 'number', description: '超时毫秒，默认 30000' },
    },
    required: ['command'],
  },
  source: 'builtin',
}

function approvalRequiredResult(
  command: string,
  matchedRule: string,
  reason: string,
): CallToolResult {
  const payload: ShellApprovalRequiredPayload = {
    [SHELL_APPROVAL_REQUIRED]: true,
    command,
    matchedRule,
    reason,
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    // 非最终失败：Runner 会拦截并改为 HITL；勿标 isError，避免 UI 先闪错误卡
    isError: false,
  }
}

export function createShellExecHandler(settings: WorkspaceSettingsService): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const command = String(args.command ?? '').trim()
    if (!command) {
      return { content: [{ type: 'text', text: 'command is required' }], isError: true }
    }

    const decision = await settings.evaluateShellCommand(
      command,
      args.cwd ? String(args.cwd) : undefined,
      {
        bypassBlacklist: Boolean(ctx.bypassShellBlacklist),
        workspaceRootOverride: ctx.sandboxRoot,
      },
    )
    if (!decision.ok) {
      if (decision.kind === 'blacklist' && decision.matchedRule && !ctx.bypassShellBlacklist) {
        return approvalRequiredResult(command, decision.matchedRule, decision.reason)
      }
      return {
        content: [{ type: 'text', text: decision.reason }],
        isError: true,
      }
    }

    const result = await runShell({
      command,
      cwd: decision.cwd,
      timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
      signal: ctx.signal,
      cgroupPath: ctx.cgroupPath,
      systemdSlice: ctx.systemdSlice,
    })

    const payload = {
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      truncated: result.truncated,
      cwd: decision.cwd,
      stdout: result.stdout,
      stderr: result.stderr,
      ...(ctx.bypassShellBlacklist ? { shellApproved: true as const } : {}),
    }
    const isError = result.timedOut || (result.exitCode !== 0 && result.exitCode !== null)
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      isError,
    }
  }
}

/** 无策略服务时的兼容 handler（测试用：不做黑白名单，cwd 原样透传） */
export const shellExecHandler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
  const command = String(args.command ?? '').trim()
  if (!command) {
    return { content: [{ type: 'text', text: 'command is required' }], isError: true }
  }

  const result = await runShell({
    command,
    cwd: args.cwd ? String(args.cwd) : undefined,
    timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
    signal: ctx.signal,
  })

  const payload = {
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    truncated: result.truncated,
    stdout: result.stdout,
    stderr: result.stderr,
  }
  const isError = result.timedOut || (result.exitCode !== 0 && result.exitCode !== null)
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError,
  }
}

export function registerShellExecTool(
  registry: ToolRegistry,
  settings: WorkspaceSettingsService,
): void {
  registry.register(
    {
      ...shellExecTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createShellExecHandler(settings),
  )
}

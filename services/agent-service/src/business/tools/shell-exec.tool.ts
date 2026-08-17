// shell_exec：本机或（会话绑定远程时）远端 Go agent 执行。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import { runShell } from '../../shared/run-shell'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import type { SshRemoteService } from '../remote/ssh-remote.service'
import {
  SHELL_APPROVAL_REQUIRED,
  type ShellApprovalRequiredPayload,
} from '../settings/shell-policy'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { runCommandInToolContext } from './run-command-in-context'

export const shellExecTool: ToolDefinition = {
  name: 'shell_exec',
  description:
    '在工作区 shell 执行命令并返回 stdout/stderr/exitCode。会话绑定 SSH/WS 远程目标时在远端执行，否则本机。适合 git、文件操作、调用 CLI。受 Shell 黑白名单约束；命中黑名单时会弹窗请求批准。',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的 shell 命令' },
      cwd: { type: 'string', description: '工作目录（可选；须在 workspaceRoot / 远端根内）' },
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
    isError: false,
  }
}

export function createShellExecHandler(
  settings: WorkspaceSettingsService,
  remote?: SshRemoteService,
): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const command = String(args.command ?? '').trim()
    if (!command) {
      return { content: [{ type: 'text', text: 'command is required' }], isError: true }
    }

    const rootOverride = ctx.remoteWorkspaceRoot ?? ctx.sandboxRoot
    const writableRoots = ctx.remoteWorkspaceRoot ? [ctx.remoteWorkspaceRoot] : ctx.writableRoots
    const decision = await settings.evaluateShellCommand(
      command,
      args.cwd ? String(args.cwd) : undefined,
      {
        bypassBlacklist: Boolean(ctx.bypassShellBlacklist),
        workspaceRootOverride: rootOverride,
        writableRoots,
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

    const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined

    try {
      const result = await runCommandInToolContext({
        command,
        cwd: decision.cwd,
        timeoutMs,
        ctx,
        remote,
      })
      const payload = {
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        truncated: result.truncated,
        cwd: decision.cwd,
        ...(result.remoteTargetId ? { remoteTargetId: result.remoteTargetId } : {}),
        stdout: result.stdout,
        stderr: result.stderr,
        ...(ctx.bypassShellBlacklist ? { shellApproved: true as const } : {}),
      }
      const isError = result.timedOut || (result.exitCode !== 0 && result.exitCode !== null)
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        isError,
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        content: [{ type: 'text', text: `command exec failed: ${msg}` }],
        isError: true,
      }
    }
  }
}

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
  remote?: SshRemoteService,
): void {
  registry.register(
    {
      ...shellExecTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createShellExecHandler(settings, remote),
  )
}

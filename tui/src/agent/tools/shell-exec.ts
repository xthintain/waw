// agent/tools/shell-exec.ts — built-in shell::exec (pwsh-native; blacklist → HITL marker).
import { runShell, DEFAULT_MAX_OUTPUT } from '../run-shell.js'
import {
  SHELL_APPROVAL_REQUIRED,
  evaluateShellPolicy,
  type ShellPolicyInput,
} from '../shell-policy.js'
import { resolvePathAgainstRoots } from './resolve-path.js'
import type { CallToolResult, ToolContext, ToolHandler, ToolDefinition } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const SHELL_EXEC_TOOL = 'shell::exec'

export const shellExecDefinition: ToolDefinition = {
  name: SHELL_EXEC_TOOL,
  description:
    '在工作区默认 cwd 下执行 shell（Windows 走 pwsh 7+，无窗口）。command 写原样 shell（勿把 JSON 的 \\" 写进命令、勿自写 \\n 转义）；默认 cwd 已在该目录，禁止再 cd 到根目录；可用相对路径进子目录。命中黑名单会弹窗审批。',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '原样 shell 命令' },
      cwd: { type: 'string', description: '可选工作目录（须在工作区根内）' },
      timeoutMs: { type: 'number', description: '超时毫秒，默认 30000' },
    },
    required: ['command'],
  },
  source: 'builtin',
  category: 'shell',
  usage:
    '执行 shell 命令。command 写原样 shell；默认 cwd 已在该目录；可进子目录（相对路径或 cwd 参数）。',
}

function approvalRequiredResult(
  command: string,
  matchedRule: string,
  reason: string,
): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ [SHELL_APPROVAL_REQUIRED]: true, command, matchedRule, reason }),
      },
    ],
    isError: false,
  }
}

export function createShellExecHandler(policy: ShellPolicyInput): ToolHandler {
  return async (args, ctx: ToolContext): Promise<CallToolResult> => {
    const command = String(args.command ?? '').trim()
    if (!command) return { content: [{ type: 'text', text: 'command is required' }], isError: true }

    const decision = evaluateShellPolicy(command, policy, {
      bypassBlacklist: ctx.bypassShellBlacklist,
    })
    if (!decision.ok) {
      if (decision.kind === 'blacklist' && decision.matchedRule && !ctx.bypassShellBlacklist) {
        return approvalRequiredResult(command, decision.matchedRule, decision.reason)
      }
      return { content: [{ type: 'text', text: decision.reason }], isError: true }
    }

    const cwdResolved = args.cwd
      ? resolvePathAgainstRoots(ctx.workspaceRoot, String(args.cwd))
      : null
    const cwd = cwdResolved && cwdResolved.ok ? cwdResolved.path : ctx.workspaceRoot
    const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined
    const result = await runShell({
      command,
      cwd,
      timeoutMs,
      signal: ctx.signal,
      maxOutputBytes: DEFAULT_MAX_OUTPUT,
    })
    const isError = result.timedOut || (result.exitCode !== 0 && result.exitCode !== null)
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              exitCode: result.exitCode,
              timedOut: result.timedOut,
              truncated: result.truncated,
              stdout: result.stdout,
              stderr: result.stderr,
            },
            null,
            2,
          ),
        },
      ],
      isError,
    }
  }
}

export function registerShellExecTool(registry: ToolRegistry, policy: ShellPolicyInput): void {
  registry.register(shellExecDefinition, createShellExecHandler(policy))
}

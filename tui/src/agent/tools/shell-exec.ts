// agent/tools/shell-exec.ts — built-in shell::exec (native shell per platform; blacklist → HITL marker).
import { runShell, DEFAULT_MAX_OUTPUT } from '../run-shell.js'
import {
  SHELL_APPROVAL_REQUIRED,
  evaluateShellPolicy,
  type ShellPolicyInput,
} from '../shell-policy.js'
import { resolvePathAgainstRoots } from './resolve-path.js'
import { platformName, resolveShellTarget, shellHint, type ShellTarget } from '../shell-target.js'
import type { CallToolResult, ToolContext, ToolHandler, ToolDefinition } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const SHELL_EXEC_TOOL = 'shell::exec'

/**
 * The description the model reads, written against the shell actually in force.
 *
 * It says which shell, because the model's first command is a guess about syntax and
 * this line is what it guesses from. The windowsHide note is Windows-only — on Linux
 * there is no window to hide, and saying so would be noise about a problem the reader
 * does not have.
 */
export function shellExecDescription(target: ShellTarget): string {
  const windowNote = target.flavor === 'pwsh' ? '，无窗口' : ''
  return `在工作区默认 cwd 下执行 shell（${platformName()} 走 ${shellHint(target)}${windowNote}）。command 写原样 shell（勿把 JSON 的 \\" 写进命令、勿自写 \\n 转义）；默认 cwd 已在该目录，禁止再 cd 到根目录；可用相对路径进子目录。名单为空时直接执行；只有用户写进黑名单的命令才需要审批。`
}

export const shellExecDefinition: ToolDefinition = {
  name: SHELL_EXEC_TOOL,
  description: shellExecDescription(resolveShellTarget()),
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

    const target = resolveShellTarget()
    const decision = evaluateShellPolicy(command, policy, {
      bypassBlacklist: ctx.bypassShellBlacklist,
      flavor: target.flavor,
    })
    if (!decision.ok) {
      if (decision.kind === 'blacklist' && decision.matchedRule && !ctx.bypassShellBlacklist) {
        return approvalRequiredResult(command, decision.matchedRule, decision.reason)
      }
      return { content: [{ type: 'text', text: decision.reason }], isError: true }
    }

    // A cwd the caller asked for but did not get is an ERROR, not a fallback. Silently
    // running in the workspace root instead is the kind of wrong that reads as right:
    // the command succeeds, the model believes it ran where it asked, and every path
    // it derives from that is now off by one directory.
    let cwd = ctx.workspaceRoot
    if (args.cwd) {
      const resolved = resolvePathAgainstRoots(ctx.workspaceRoot, String(args.cwd))
      if (!resolved.ok) {
        return {
          content: [
            {
              type: 'text',
              text: `cwd not usable: ${String(args.cwd)} (${resolved.reason ?? 'resolves outside the workspace root'}). Retry with a path inside the workspace, or omit cwd to use the root.`,
            },
          ],
          isError: true,
        }
      }
      cwd = resolved.path
    }
    const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined
    const result = await runShell({
      command,
      cwd,
      timeoutMs,
      signal: ctx.signal,
      maxOutputBytes: DEFAULT_MAX_OUTPUT,
      shell: target,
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

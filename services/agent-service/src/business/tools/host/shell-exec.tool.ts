// shell_exec：本机或（会话绑定远程时）远端 Go agent 执行。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import { runShell, shellKindHint } from '../../../shared/run-shell'
import type { WorkspaceSettingsService } from '../../settings/workspace-settings.service'
import type { SshRemoteService } from '../../remote/ssh-remote.service'
import {
  SHELL_APPROVAL_REQUIRED,
  type ShellApprovalRequiredPayload,
} from '../../settings/shell-policy'
import type { ToolHandler, ToolRegistry } from '../surface/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '../surface/builtin-ids'
import { runCommandInToolContext } from './run-command-in-context'
import { buildProxyEnv } from './run-command-in-context'
import { sanitizeShellToolArgs } from './repair-shell-json-escape'
import { layerLogger } from '../../../shared/logger'

const log = layerLogger('shell-exec', 'tool', 'basic')

const isWin = process.platform === 'win32'
const SHELL_EXAMPLES = isWin
  ? 'dir、Get-Content README.md、Select-String -Pattern "foo" src/*'
  : 'ls、grep -rn "foo" src'
/**
 * 执行环境提示。POSIX 侧写 `/bin/sh` 而非 `bash`：`runShell` 的 POSIX 分支走
 * `spawn(cmd, { shell: true })`，Node 用的是 `/bin/sh`（多数发行版指向 dash），
 * 数组、`[[ ]]`、`function` 等 bash 扩展在此不可用。Windows 侧同理不能钉死 pwsh 7+：
 * 没装 PS7 的机器会回退到内置 5.1，描述必须说真正在跑的那个 shell，否则模型会写出
 * `&&` / `??` 这类 5.1 直接解析失败的语法。
 */
const SHELL_KIND_HINT = shellKindHint()

export const shellExecTool: ToolDefinition = {
  name: 'shell::exec',
  description: `在工作区默认 cwd 下执行 shell（会话绑定远程则在远端；${SHELL_KIND_HINT}）。具体默认路径由本轮 tools[] 描述注入；禁止再 cd 到该路径。command 写原样 shell（按平台解释语法）；不要把 JSON 的 \\" 写进命令。受 Shell 黑白名单约束；命中黑名单会弹窗审批。已设置 shell 代理时自动注入 HTTP(S)_PROXY 环境变量。`,
  inputSchema: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: `原样 shell 命令（非 JSON 转义串）。示例：${SHELL_EXAMPLES}。进程已在默认 cwd 启动，勿再 cd 到该路径；勿在命令里写 \\"。`,
      },
      cwd: {
        type: 'string',
        description: '可选工作目录。仅当工作区策略 allowCustomCwd=true 时生效；否则请用相对路径。',
      },
      timeoutMs: { type: 'number', description: '超时毫秒，默认 30000' },
    },
    required: ['command'],
  },
  usage: `执行 shell 命令（${SHELL_KIND_HINT}）。command 写原样 shell（勿把 JSON 的 " 写进命令、勿自写 \\n 转义）；默认 cwd 已在该目录，禁止再 cd 到根目录；可进子目录（相对路径或 cwd 参数）。绑定远程目标时在远端执行。已设置 shell 代理（shell::set_proxy）时自动走代理。`,
  source: 'builtin',
  category: 'shell',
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
    const requestId = ctx.requestId
    const cleaned = sanitizeShellToolArgs(args) as Record<string, unknown>
    const command = String(cleaned.command ?? '').trim()
    if (!command) {
      log.warn(
        { requestId, event: 'shell.exec.failed', reason: 'command required' },
        'shell::exec command required',
      )
      return { content: [{ type: 'text', text: 'command is required' }], isError: true }
    }
    log.info(
      { requestId, event: 'shell.exec.start', remote: Boolean(ctx.remoteTargetId) },
      'shell::exec start',
    )
    const t0 = Date.now()

    const rootOverride = ctx.remoteWorkspaceRoot ?? ctx.sandboxRoot
    const writableRoots = ctx.remoteWorkspaceRoot ? [ctx.remoteWorkspaceRoot] : ctx.writableRoots

    const decision = await settings.evaluateShellCommand(
      command,
      cleaned.cwd ? String(cleaned.cwd) : undefined,
      {
        bypassBlacklist: Boolean(ctx.bypassShellBlacklist),
        workspaceRootOverride: rootOverride,
        writableRoots,
      },
    )
    if (!decision.ok) {
      if (decision.kind === 'blacklist' && decision.matchedRule && !ctx.bypassShellBlacklist) {
        log.warn(
          { requestId, event: 'shell.exec.pending_approval', ms: Date.now() - t0 },
          'shell::exec approval required',
        )
        return approvalRequiredResult(command, decision.matchedRule, decision.reason)
      }
      log.warn(
        { requestId, event: 'shell.exec.failed', ms: Date.now() - t0, reason: decision.reason },
        'shell::exec rejected',
      )
      return {
        content: [{ type: 'text', text: decision.reason }],
        isError: true,
      }
    }

    const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined
    const proxyEnv = buildProxyEnv(ctx.shellProxy)

    try {
      const result = await runCommandInToolContext({
        command,
        cwd: decision.cwd,
        timeoutMs,
        ctx,
        remote,
        env: proxyEnv,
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
      log.info(
        {
          requestId,
          event: 'shell.exec.done',
          ms: Date.now() - t0,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          isError,
        },
        'shell::exec done',
      )
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        isError,
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error(
        { requestId, event: 'shell.exec.failed', ms: Date.now() - t0, err: msg },
        'shell::exec failed',
      )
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
    env: buildProxyEnv(ctx.shellProxy),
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

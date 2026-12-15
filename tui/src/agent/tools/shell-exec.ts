// agent/tools/shell-exec.ts — built-in shell::exec (native shell per platform; blacklist → HITL marker).
import {
  SHELL_APPROVAL_REQUIRED,
  evaluateShellPolicy,
  type ShellPolicyInput,
} from '../shell-policy.js'
import { resolvePathAgainstRoots } from './resolve-path.js'
import { platformName, resolveShellTarget, shellHint, type ShellTarget } from '../shell-target.js'
import type { CallToolResult, ToolContext, ToolHandler, ToolDefinition } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'
import { execShellWithBudget, type ShellTaskRuntime } from './shell-budget.js'
import { getRemoteWorkspace } from '../session-workspace.js'
import { remoteToolRouting } from '../remote/routing.js'
import { remoteRoots, resolveRemotePath } from '../remote/paths.js'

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
  return `在工作区默认 cwd 下执行 shell（${platformName()} 走 ${shellHint(target)}${windowNote}）。command 写原样 shell（勿把 JSON 的 \\" 写进命令、勿自写 \\n 转义）；默认 cwd 已在该目录，禁止再 cd 到根目录；可用相对路径进子目录。命中配置的黑名单或内置破坏性规则（递归删除、格式化磁盘、夺取所有权）的命令需要审批；其余直接执行。`
}

export const shellExecDefinition: ToolDefinition = {
  name: SHELL_EXEC_TOOL,
  description: shellExecDescription(resolveShellTarget()),
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '原样 shell 命令' },
      cwd: { type: 'string', description: '可选工作目录（须在工作区根内）' },
      timeoutMs: {
        type: 'number',
        description:
          '前台等待毫秒，不是命令超时，也不能让命令跑得更久：只能比宿主预算更短。桌面端最多等前台预算（默认 120000），到点自动转后台，调大无效；0 = 立即转后台。CLI 到期终止进程（默认 30000）。',
      },
      background: {
        type: 'boolean',
        description:
          '桌面端：立即转入后台任务、不等待。构建/测试/安装/部署/巡检等长命令应设为 true（或直接用 cmd::task action=start）。CLI 忽略。',
      },
      shell: {
        type: 'string',
        enum: ['auto', 'powershell', 'gitbash', 'posix'],
        description:
          '仅远端：command 用哪种 shell 执行。Windows 远端默认 PowerShell；命令本身是 POSIX 语法（for …; do、find、grep、$VAR、mkdir -p）时设 gitbash，不要两种语法混写。POSIX 远端忽略。',
      },
    },
    required: ['command'],
  },
  source: 'builtin',
  scope: 'workspace',
  remoteHandler: true,
  category: 'shell',
  backgroundable: true,
  usage:
    '执行 shell 命令。单纯读取工作区文件内容或列目录时，推荐优先用更轻快且支持同轮并发的 fs::read_file（支持 startLine/endLine 行号分段）或 fs::list_dir；需要搜索、管道、复杂脚本或执行命令时直接用本工具（不禁止用本工具读文件）。' +
    'command 写原样 shell；默认 cwd 已在该目录；可进子目录（相对路径或 cwd 参数）。' +
    '桌面端有前台预算（默认 2 分钟，是上限不是默认值）：超时自动转入后台任务并立即返回 taskId，任务结束后自动通知会话；' +
    '长命令（构建/测试/安装/部署/巡检）应直接设 background:true 或用 cmd::task action=start，不要用大 timeoutMs 在前台等。' +
    '可用 cmd::task 查看/终止。' +
    '远端（尤其 Windows）可以用 shell 参数选 powershell 或 gitbash：按自己写的是哪种语法选，不要混写。',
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

export function createShellExecHandler(
  policy: ShellPolicyInput,
  runtime?: ShellTaskRuntime,
): ToolHandler {
  return async (args, ctx: ToolContext): Promise<CallToolResult> => {
    const command = String(args.command ?? '').trim()
    if (!command) return { content: [{ type: 'text', text: 'command is required' }], isError: true }

    const requestedShell = String(args.shell ?? '')
      .trim()
      .toLowerCase()
    if (requestedShell && !['auto', 'powershell', 'gitbash', 'posix'].includes(requestedShell)) {
      return {
        content: [
          {
            type: 'text',
            text: `shell 只能是 auto / powershell / gitbash / posix，收到「${requestedShell}」。`,
          },
        ],
        isError: true,
      }
    }
    const remoteShell =
      requestedShell === 'powershell'
        ? 'powershell'
        : requestedShell === 'gitbash'
          ? 'gitbash'
          : requestedShell === 'posix'
            ? 'posix'
            : undefined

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

    // A remote-bound conversation runs this command on the OTHER host. The
    // router does not intercept shell::exec (that would bypass the policy and
    // approval above), so the handler hands the provider in itself.
    const bound = getRemoteWorkspace(ctx.sessionId)
    const remote = bound ? remoteToolRouting.workspacePort(ctx.sessionId) : null
    if (bound && !remote) {
      return {
        content: [
          {
            type: 'text',
            text: `当前会话绑定远端工作区 ssh://${bound.sshHost}${bound.root}，但远端传输没有安装（桌面桥接插件缺失）。命令没有执行；不要改用本机 shell。`,
          },
        ],
        isError: true,
      }
    }

    // A cwd the caller asked for but did not get is an ERROR, not a fallback. Silently
    // running in the workspace root instead is the kind of wrong that reads as right:
    // the command succeeds, the model believes it ran where it asked, and every path
    // it derives from that is now off by one directory.
    let cwd = ctx.workspaceRoot
    if (args.cwd) {
      // Remote paths are POSIX on the other host; resolving them with the local
      // platform's path module would turn /data/ws into C:\data\ws on Windows.
      const resolved =
        bound && remote
          ? resolveRemotePath(remoteRoots(bound.root), String(args.cwd))
          : resolvePathAgainstRoots(ctx.workspaceRoot, String(args.cwd))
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
    const { execution, isError } = await execShellWithBudget(
      {
        command,
        cwd,
        ...(timeoutMs != null ? { timeoutMs } : {}),
        background: args.background === true,
        signal: ctx.signal,
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
        ...(ctx.origin ? { origin: ctx.origin } : {}),
        shell: target,
        ...(remote ? { remote } : {}),
        ...(remote && remoteShell ? { remoteShell } : {}),
      },
      runtime,
    )
    return {
      content: [{ type: 'text', text: JSON.stringify(execution, null, 2) }],
      isError,
      ...(execution.task ? { task: execution.task } : {}),
    }
  }
}

export function registerShellExecTool(
  registry: ToolRegistry,
  policy: ShellPolicyInput,
  runtime?: ShellTaskRuntime,
): void {
  registry.register(shellExecDefinition, createShellExecHandler(policy, runtime))
}

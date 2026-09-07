// 复制自 agent-service@8cce5c34 cli/shell-policy.ts + business/tools/shell-exec.tool.ts（fork 合并）。
// 剪除：WorkspaceSettingsService.evaluateShellCommand（改用 cli 三态策略门）、
// 远端执行分支（runCommandInToolContext / SshRemoteService）、remote 语料。
// shell::exec 策略网关：execute 前先 evaluateShellCommand（黑名单 → HITL 审批标记、
// cwd 落根、deny 硬拒），通过后走 runShell（超时/截断/中断）+ buildProxyEnv（代理注入）。
//
// 三态（与 agent-service config.settings.shellPolicy 对齐）：
//   ask            → 黑名单拦截；cwd 强制 workspace root
//   allowCustomCwd → 黑名单拦截；cwd 可自定义但须落在 root 内
//   whitelist      → 拒绝所有 shell（deny 语义）
import { isAbsolute, normalize, resolve, sep } from 'node:path'
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import { runShell } from '../run-shell.js'
import {
  DEFAULT_SHELL_BLACKLIST,
  SHELL_APPROVAL_REQUIRED,
  evaluateShellPolicy,
} from './shell-policy.js'
import { sanitizeShellToolArgs } from './repair-shell-json-escape.js'
import type { ToolContext, ToolHandler, ToolRegistry } from './registry.js'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids.js'

export type ChildShellPolicy = 'ask' | 'allowCustomCwd' | 'whitelist'

export interface ChildShellPolicyConfig {
  policy: ChildShellPolicy
  workspaceRoot?: string
}

export type ChildShellDecision =
  | { ok: true; cwd: string }
  | {
      ok: false
      reason: string
      kind?: 'empty' | 'blacklist' | 'whitelist' | 'cwd'
      matchedRule?: string
    }
/** 根据代理设置拼出 shell 子进程环境变量；url 为空则返回空对象。 */
export function buildProxyEnv(proxy?: { url?: string; noProxy?: string }): Record<string, string> {
  const url = proxy?.url?.trim()
  if (!url) return {}
  const noProxy = proxy?.noProxy?.trim() || 'localhost,127.0.0.1,::1'
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    ALL_PROXY: url,
    all_proxy: url,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  }
}

function isPathInsideRoot(root: string, candidate: string): boolean {
  const r = normalize(resolve(root))
  const c = normalize(resolve(candidate))
  if (c === r) return true
  const prefix = r.endsWith(sep) ? r : r + sep
  return c.startsWith(prefix)
}

/** 从 env 折出策略；缺省回退 'ask' + 进程 cwd。 */
export function readShellPolicyFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ChildShellPolicyConfig {
  const raw = env.WAW_SHELL_POLICY as ChildShellPolicy | undefined
  const policy: ChildShellPolicy =
    raw === 'ask' || raw === 'allowCustomCwd' || raw === 'whitelist' ? raw : 'ask'
  return { policy, workspaceRoot: env.WAW_WS_ROOT?.trim() || undefined }
}

/**
 * 评估一条 shell 命令：先黑名单/白名单，再 cwd 落根。
 * whitelist（deny）用黑名单通配 '*' 拒绝一切非空命令（空命令已被 empty 分支拦截）。
 */
export function evaluateChildShellCommand(
  command: string,
  cwd: string | undefined,
  config: ChildShellPolicyConfig,
): ChildShellDecision {
  const cmd = command.trim()
  if (!cmd) return { ok: false, kind: 'empty', reason: 'command is empty' }
  const root = resolve(config.workspaceRoot?.trim() || process.cwd())

  const policyForEval =
    config.policy === 'whitelist'
      ? { blacklist: ['*'] as string[], whitelist: [] as string[] }
      : { blacklist: [...DEFAULT_SHELL_BLACKLIST], whitelist: [] as string[] }
  const res = evaluateShellPolicy(cmd, policyForEval)
  if (!res.ok) {
    return { ok: false, kind: res.kind, reason: res.reason, matchedRule: res.matchedRule }
  }

  const allowCustomCwd = config.policy === 'allowCustomCwd' && Boolean(cwd?.trim())
  if (!allowCustomCwd) {
    return { ok: true, cwd: root }
  }
  const raw = cwd!.trim()
  const resolved = isAbsolute(raw) ? normalize(resolve(raw)) : normalize(resolve(root, raw))
  if (!isPathInsideRoot(root, resolved)) {
    return {
      ok: false,
      kind: 'cwd',
      reason: `cwd outside workspace root: ${resolved} (root=${root})`,
    }
  }
  return { ok: true, cwd: resolved }
}

const isWin = process.platform === 'win32'
const SHELL_KIND_HINT = isWin ? 'Windows 走 pwsh 7+（无窗口）' : 'Linux 走 bash'

export const shellExecTool: ToolDefinition = {
  name: 'shell::exec',
  description: `在工作区默认 cwd 下执行 shell（${SHELL_KIND_HINT}）。具体默认路径由本轮 system 提示注入；禁止再 cd 到该路径。command 写原样 shell（按平台解释语法）；不要把 JSON 的 \\" 写进命令。受 Shell 黑名单约束；命中黑名单会弹窗审批。`,
  inputSchema: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description:
          '原样 shell 命令（非 JSON 转义串）。进程已在默认 cwd 启动，勿再 cd 到该路径；勿在命令里写 \\"。',
      },
      cwd: {
        type: 'string',
        description: '可选工作目录。仅当 shell 策略 allowCustomCwd=true 时生效；否则请用相对路径。',
      },
      timeoutMs: { type: 'number', description: '超时毫秒，默认 30000' },
    },
    required: ['command'],
  },
  usage: `执行 shell 命令（${SHELL_KIND_HINT}）。command 写原样 shell（勿把 JSON 的 " 写进命令、勿自写 \\n 转义）；默认 cwd 已在该目录，禁止再 cd 到根目录；可进子目录（相对路径）。`,
  source: 'builtin',
  category: 'shell',
}

/**
 * 构造带策略门的 shell::exec handler。execute 前先 evaluateChildShellCommand：
 *   - 命中黑名单 / deny / cwd 越根 → isError 拒绝，不执行；
 *   - 通过 → 复用 runShell（超时/截断/中断）+ buildProxyEnv（shell 代理注入）。
 */
export function createPolicyShellExecHandler(config: ChildShellPolicyConfig): ToolHandler {
  return async (args, ctx: ToolContext): Promise<CallToolResult> => {
    const cleaned = sanitizeShellToolArgs(args) as Record<string, unknown>
    const command = String(cleaned.command ?? '').trim()
    if (!command) {
      return { content: [{ type: 'text', text: 'command is required' }], isError: true }
    }
    // 线程级覆盖：本轮 RunParams.sandboxRoot 优先于 composition 冻结的全局根。
    const effectiveConfig = ctx.sandboxRoot ? { ...config, workspaceRoot: ctx.sandboxRoot } : config
    const decision = evaluateChildShellCommand(
      command,
      cleaned.cwd ? String(cleaned.cwd) : undefined,
      effectiveConfig,
    )
    if (!decision.ok) {
      // whitelist（deny）或 cwd 越根 → 硬拒绝；ask/allowCustomCwd 的黑名单命中 → 返回
      // ShellApprovalRequiredPayload（JSON 文本），让 AgentRunner 的 detectToolApproval 拦下，
      // 转 human_in_the_loop → TUI 审批流。cwd 越根不可批准，仍硬拒。
      if (decision.kind === 'blacklist' && config.policy !== 'whitelist') {
        const payload = {
          [SHELL_APPROVAL_REQUIRED]: true,
          command,
          matchedRule: decision.matchedRule ?? 'unknown',
          reason: decision.reason,
        }
        return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
      }
      return {
        content: [
          {
            type: 'text',
            text:
              decision.kind === 'blacklist' && decision.matchedRule
                ? `shell command blocked by blacklist: ${decision.matchedRule}`
                : decision.reason,
          },
        ],
        isError: true,
      }
    }
    const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined
    const result = await runShell({
      command,
      cwd: decision.cwd,
      timeoutMs,
      signal: ctx.signal,
      env: buildProxyEnv(ctx.shellProxy),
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

export function registerShellExecTool(
  registry: ToolRegistry,
  config: ChildShellPolicyConfig,
): void {
  registry.register(
    {
      ...shellExecTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createPolicyShellExecHandler(config),
  )
}

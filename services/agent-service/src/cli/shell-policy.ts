// cli/shell-policy：embed 子进程侧的 shell::exec 策略网关（轻量版）。
// 原项目容器用 WorkspaceSettingsService.evaluateShellCommand（读工作区设置文件/DB），
// embed 子进程不引导 Nest/不连 DB，故从 spawn env（vscode 侧 WAW_SHELL_POLICY / WAW_WS_ROOT）
// 折出策略，复用 business/settings/shell-policy.ts 的纯函数 evaluateShellPolicy 做
// 黑名单/白名单判定，另补 cwd 落根校验。
//
// 三态（与 config.settings.shellPolicy 对齐，见 vscode webAgentConfigTypes.ts）：
//   ask            → 黑名单拦截；cwd 强制 workspace root
//   allowCustomCwd → 黑名单拦截；cwd 可自定义但须落在 root 内
//   whitelist      → 拒绝所有 shell（UI deny 语义）
//
// 方向：cli（子进程入口）→ business（纯函数/执行器）单向依赖，与 stdin-server 一致。
import { isAbsolute, normalize, resolve, sep } from 'node:path'
import type { CallToolResult } from '@waw/shared-types'
import {
  DEFAULT_SHELL_BLACKLIST,
  SHELL_APPROVAL_REQUIRED,
  evaluateShellPolicy,
} from '../business/settings/shell-policy'
import { runShell } from '../shared/run-shell'
import { buildProxyEnv } from '../business/tools/host/run-command-in-context'
import { sanitizeShellToolArgs } from '../business/tools/host/repair-shell-json-escape'
import type { ToolContext, ToolHandler } from '../business/tools/surface/tool-registry'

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

function isPathInsideRoot(root: string, candidate: string): boolean {
  const r = normalize(resolve(root))
  const c = normalize(resolve(candidate))
  if (c === r) return true
  const prefix = r.endsWith(sep) ? r : r + sep
  return c.startsWith(prefix)
}

/** 从 spawn env 折出策略；缺省回退 'ask' + 进程 cwd（与 vscode config 默认一致）。 */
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

/**
 * 构造带策略门的 shell::exec handler。execute 前先 evaluateChildShellCommand：
 *   - 命中黑名单 / deny / cwd 越根 → isError 拒绝，不执行；
 *   - 通过 → 复用 runShell（超时/截断/中断）+ buildProxyEnv（shell 代理注入）。
 * 供 stdin-server 在 registerBuiltinTools 后覆盖默认 shellExecHandler。
 */
export function createPolicyShellExecHandler(config: ChildShellPolicyConfig): ToolHandler {
  return async (args, ctx: ToolContext): Promise<CallToolResult> => {
    const cleaned = sanitizeShellToolArgs(args) as Record<string, unknown>
    const command = String(cleaned.command ?? '').trim()
    if (!command) {
      return { content: [{ type: 'text', text: 'command is required' }], isError: true }
    }
    // 线程级覆盖：本轮 RunParams.sandboxRoot（会话 worktree）优先于 spawn 时冻结的全局根。
    // 子进程单实例下 shell 策略门按「当前 run 的工作区根」判定，fs::*/shell::exec 随之落根。
    const effectiveConfig = ctx.sandboxRoot ? { ...config, workspaceRoot: ctx.sandboxRoot } : config
    const decision = evaluateChildShellCommand(
      command,
      cleaned.cwd ? String(cleaned.cwd) : undefined,
      effectiveConfig,
    )
    if (!decision.ok) {
      // whitelist（deny）或 cwd 越根 → 硬拒绝；ask/allowCustomCwd 的黑名单命中 → 返回
      // ShellApprovalRequiredPayload（JSON 文本），让 AgentRunner 的 detectToolApproval 拦下，
      // 转 human_in_the_loop → vscode Chat 审批流（与工具审批门对齐）。cwd 越根不可批准，仍硬拒。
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
    }
    const isError = result.timedOut || (result.exitCode !== 0 && result.exitCode !== null)
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      isError,
    }
  }
}

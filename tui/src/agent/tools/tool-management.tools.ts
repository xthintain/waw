// 复制自 agent-service@8cce5c34 business/tools/tool-management.tools.ts（fork）。
// 剪除面：
//   1) WorkspaceSettingsService / SshRemoteService / run-command-in-context 不搬——
//      register 模板工具的执行改用 TUI runShell（本机 runShell 直驱：超时/截断/中断/pwsh 原生），
//      cwd 取 callCtx.sandboxRoot ?? defaultCwd（对齐 web workspaceRootOverride ?? 全局根语义）；
//   2) 签名定稿：registerToolManagementTools(registry, surface, defaultCwd, disableStore?)——
//      surface 作显式参数传入（handlers 优先取 ctx.toolSurface，缺失时兜底参数 surface）；
//   3) PROTECTED_TOOL_NAMES：去掉 'ui::present'（TUI 无该工具），追加 plugin::list/configure/
//      reload/uninstall/import（Task 10 名单，防提前禁用）；
//   4) 代理 env 复用 shell.tool.ts 导出的 buildProxyEnv（同签名）。
// 保留：register/disable/enable/list 四工具定义与文案、collectNames/resolveDisableName/
//       sanitizeToolName/applyTemplate/textResult、disable 双写（surface + SessionToolDisableStore）、
//       避免对元工具禁用（PROTECTED_TOOL_NAMES 跳过）、动态工具可覆盖同名（DYNAMIC_PLUGIN_ID）。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import { runShell } from '../run-shell.js'
import { buildProxyEnv, evaluateChildShellCommand, readShellPolicyFromEnv } from './shell.tool.js'
import { SHELL_APPROVAL_REQUIRED } from './shell-policy.js'
import { isBuiltinToolDef } from './tool-surface.js'
import type { RunToolSurface } from './tool-surface.js'
import type { ToolHandler, ToolRegistry } from './registry.js'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids.js'
import {
  isReadImageToolName,
  READ_IMAGE_TOOL_NAME,
  type SessionToolDisableStore,
} from './session-tool-disables.js'
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('tool-management', 'tool', 'basic')

const DYNAMIC_PLUGIN_ID = 'runtime:dynamic'
const DYNAMIC_PLUGIN_NAME = 'Dynamic'

/** 不可被 disable_tools 关掉的元工具（TUI 相机：web 名单去 ui::present + 加 plugin::* 五个） */
export const PROTECTED_TOOL_NAMES = new Set([
  'shell::register',
  'shell::disable',
  'shell::enable',
  'shell::list',
  'misc::ask_human',
  'tool::load',
  'tool::search',
  'plugin::list',
  'plugin::configure',
  'plugin::reload',
  'plugin::uninstall',
  'plugin::import',
])

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

function sanitizeToolName(raw: string): string | null {
  const n = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
  if (!n || n.length > 64) return null
  if (!/^[a-z][a-z0-9_]*$/.test(n)) return null
  return n
}

/** {{arg}} 替换；缺失键留空 */
function applyTemplate(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const v = args[key]
    if (v == null) return ''
    return String(v)
  })
}

export const registerToolTool: ToolDefinition = {
  name: 'shell::register',
  description:
    '向本进程注册一个临时扩展工具（本轮自动 load）。实现仅为 shell 模板：commandTemplate 中用 {{arg}} 插值。不可覆盖内置工具名。',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: '工具名（小写字母开头，[a-z0-9_]）' },
      description: { type: 'string' },
      commandTemplate: {
        type: 'string',
        description: 'shell 命令模板，如 echo {{message}}',
      },
      inputSchema: {
        type: 'object',
        description: '可选 JSON Schema（properties）；默认接受任意对象参数',
      },
    },
    required: ['name', 'description', 'commandTemplate'],
  },
  usage:
    '向本进程注册临时扩展工具（shell 模板，commandTemplate 中用 {{arg}} 插值）。不可覆盖内置名。',
  source: 'builtin',
}

export const disableToolsTool: ToolDefinition = {
  name: 'shell::disable',
  description:
    '临时禁用本会话 tools 广告中的工具（仍注册但不出现在 tools[]，调用会失败）。不可禁用 register_tool/disable_tools/enable_tools/human_input 等元工具。',
  inputSchema: {
    type: 'object',
    properties: {
      names: { type: 'array', items: { type: 'string' } },
      name: { type: 'string' },
    },
  },
  usage: '禁用本会话工具广告。不可禁用元工具。',
  source: 'builtin',
}

export const enableToolsTool: ToolDefinition = {
  name: 'shell::enable',
  description: '重新启用此前 disable_tools 禁用的工具。传 names 或 name；空则启用全部已禁用项。',
  inputSchema: {
    type: 'object',
    properties: {
      names: { type: 'array', items: { type: 'string' } },
      name: { type: 'string' },
    },
  },
  usage: '重新启用此前禁用的工具；传 names/name，空则启用全部。',
  source: 'builtin',
}

export const listRunToolsTool: ToolDefinition = {
  name: 'shell::list',
  description: '列出本轮工具广告状态：enabled / disabled / advertised 扩展工具。',
  inputSchema: { type: 'object', properties: {} },
  usage: '列出本轮工具广告状态：enabled/disabled/advertised 扩展工具。',
  source: 'builtin',
}

function collectNames(args: Record<string, unknown>): string[] {
  const out: string[] = []
  if (typeof args.name === 'string' && args.name.trim()) out.push(args.name.trim())
  if (Array.isArray(args.names)) {
    for (const n of args.names) {
      if (typeof n === 'string' && n.trim()) out.push(n.trim())
    }
  }
  return [...new Set(out)]
}

function resolveDisableName(registry: ToolRegistry, raw: string): string | null {
  const name = raw.trim()
  if (!name) return null
  if (registry.get(name)) return name
  if (isReadImageToolName(name) && registry.get(READ_IMAGE_TOOL_NAME)) return READ_IMAGE_TOOL_NAME
  return null
}

export function registerToolManagementTools(
  registry: ToolRegistry,
  surface: RunToolSurface,
  defaultCwd: string,
  disableStore?: SessionToolDisableStore,
): void {
  // 策略门配置：与 shell::exec 同源（WAW_SHELL_POLICY / WAW_WS_ROOT），
  // 动态工具的模板命令执行同样受黑名单/白名单/落根约束（Review 2026-09-09 登记的安全缺口）。
  const shellConfig = readShellPolicyFromEnv()
  const wrap = (def: ToolDefinition, handler: ToolHandler) =>
    registry.register(
      {
        ...def,
        pluginId: BUILTIN_PLUGIN_ID,
        pluginName: BUILTIN_PLUGIN_NAME,
        source: 'builtin',
      },
      handler,
    )

  wrap(registerToolTool, async (args, ctx) => {
    const requestId = ctx.requestId
    log.info(
      { requestId, event: 'register_tool.start', name: args.name ?? undefined },
      'shell::register start',
    )
    const t0 = Date.now()
    const name = sanitizeToolName(String(args.name ?? ''))
    if (!name) {
      log.warn(
        { requestId, event: 'register_tool.failed', ms: Date.now() - t0, reason: 'invalid name' },
        'shell::register invalid name',
      )
      return textResult({ error: 'invalid tool name' }, true)
    }
    if (PROTECTED_TOOL_NAMES.has(name) || registry.get(name)) {
      const existing = registry.get(name)
      if (existing && isBuiltinToolDef(existing.definition)) {
        log.warn(
          {
            requestId,
            event: 'register_tool.failed',
            ms: Date.now() - t0,
            name,
            reason: 'builtin',
          },
          'shell::register cannot override builtin',
        )
        return textResult({ error: 'cannot override builtin tool', name }, true)
      }
      if (PROTECTED_TOOL_NAMES.has(name)) {
        log.warn(
          {
            requestId,
            event: 'register_tool.failed',
            ms: Date.now() - t0,
            name,
            reason: 'protected',
          },
          'shell::register name reserved',
        )
        return textResult({ error: 'name reserved', name }, true)
      }
      // 允许覆盖同名 dynamic
      if (existing && existing.definition.pluginId !== DYNAMIC_PLUGIN_ID) {
        log.warn(
          {
            requestId,
            event: 'register_tool.failed',
            ms: Date.now() - t0,
            name,
            reason: 'already registered',
          },
          'shell::register name already registered',
        )
        return textResult({ error: 'tool name already registered', name }, true)
      }
      if (existing) registry.unregister(name)
    }
    const description = String(args.description ?? '').trim() || name
    const commandTemplate = String(args.commandTemplate ?? '').trim()
    if (!commandTemplate) {
      log.warn(
        {
          requestId,
          event: 'register_tool.failed',
          ms: Date.now() - t0,
          name,
          reason: 'no commandTemplate',
        },
        'shell::register commandTemplate required',
      )
      return textResult({ error: 'commandTemplate required' }, true)
    }

    const inputSchema: ToolDefinition['inputSchema'] =
      args.inputSchema && typeof args.inputSchema === 'object'
        ? (args.inputSchema as ToolDefinition['inputSchema'])
        : {
            type: 'object',
            properties: {},
          }

    const def: ToolDefinition = {
      name,
      description,
      inputSchema,
      source: 'plugin',
      pluginId: DYNAMIC_PLUGIN_ID,
      pluginName: DYNAMIC_PLUGIN_NAME,
    }

    const handler: ToolHandler = async (callArgs, callCtx) => {
      const surf = callCtx.toolSurface ?? surface
      if (surf?.isDisabled(name)) {
        return textResult({ error: 'tool disabled for this run', name }, true)
      }
      const command = applyTemplate(commandTemplate, callArgs)
      try {
        // 策略门（与 shell::exec 同款）：黑名单命中 → SHELL_APPROVAL_REQUIRED 走 HITL；
        // whitelist / 拒绝对 → 硬拒；cwd 恒为决策落根后的路径（sandboxRoot ?? defaultCwd 为根）。
        const effectiveConfig = {
          ...shellConfig,
          workspaceRoot: callCtx.sandboxRoot ?? defaultCwd,
        }
        const decision = evaluateChildShellCommand(command, undefined, effectiveConfig)
        if (!decision.ok) {
          if (decision.kind === 'blacklist' && shellConfig.policy !== 'whitelist') {
            return textResult({
              [SHELL_APPROVAL_REQUIRED]: true,
              command,
              matchedRule: decision.matchedRule ?? 'unknown',
              reason: decision.reason,
            })
          }
          return textResult(
            {
              error:
                decision.kind === 'blacklist' && decision.matchedRule
                  ? `shell command blocked by blacklist: ${decision.matchedRule}`
                  : decision.reason,
            },
            true,
          )
        }
        const cwd = decision.cwd
        const result = await runShell({
          command,
          cwd,
          signal: callCtx.signal,
          env: buildProxyEnv(callCtx.shellProxy),
        })
        return textResult(
          {
            exitCode: result.exitCode,
            timedOut: result.timedOut,
            truncated: result.truncated,
            stdout: result.stdout,
            stderr: result.stderr,
            command,
            cwd,
          },
          result.timedOut || (result.exitCode !== 0 && result.exitCode !== null),
        )
      } catch (err) {
        return textResult(
          {
            error: err instanceof Error ? err.message : String(err),
            command,
          },
          true,
        )
      }
    }

    registry.register(def, handler)
    const advertised = (ctx.toolSurface ?? surface).advertise([name])
    log.info(
      {
        requestId,
        event: 'register_tool.done',
        ms: Date.now() - t0,
        name,
        advertised: advertised.length,
      },
      'shell::register done',
    )
    return textResult({
      registered: name,
      advertised,
      hint: '工具已加入本轮 tools[]，可直接 function-call',
    })
  })

  wrap(disableToolsTool, async (args, ctx) => {
    const requestId = ctx.requestId
    log.info(
      { requestId, event: 'disable_tools.start', names: collectNames(args) },
      'shell::disable start',
    )
    const t0 = Date.now()
    const surf = ctx.toolSurface ?? surface
    if (!surf) {
      return textResult({ error: 'no run tool surface' }, true)
    }
    const names = collectNames(args)
    if (names.length === 0) return textResult({ error: 'name or names required' }, true)
    const disabled: string[] = []
    const skipped: Array<{ name: string; reason: string }> = []
    for (const n of names) {
      if (PROTECTED_TOOL_NAMES.has(n)) {
        skipped.push({ name: n, reason: 'protected' })
        continue
      }
      const resolved = resolveDisableName(registry, n)
      if (!resolved) {
        skipped.push({ name: n, reason: 'not found' })
        continue
      }
      surf.disable(resolved)
      disabled.push(resolved)
    }
    if (ctx.sessionId && disabled.length) disableStore?.disable(ctx.sessionId, disabled)
    log.info(
      {
        requestId,
        event: 'disable_tools.done',
        ms: Date.now() - t0,
        disabled: disabled.length,
        skipped: skipped.length,
      },
      'shell::disable done',
    )
    return textResult({ disabled, skipped })
  })

  wrap(enableToolsTool, async (args, ctx) => {
    const requestId = ctx.requestId
    log.info(
      { requestId, event: 'enable_tools.start', names: collectNames(args) },
      'shell::enable start',
    )
    const t0 = Date.now()
    const surf = ctx.toolSurface ?? surface
    if (!surf) {
      return textResult({ error: 'no run tool surface' }, true)
    }
    const names = collectNames(args)
    const enabled =
      names.length === 0
        ? surf.enableAll()
        : surf.enable(names.map((n) => resolveDisableName(registry, n) ?? n))
    if (ctx.sessionId) {
      if (names.length === 0) disableStore?.enableAll(ctx.sessionId)
      else disableStore?.enable(ctx.sessionId, enabled)
    }
    log.info(
      { requestId, event: 'enable_tools.done', ms: Date.now() - t0, enabled: enabled.length },
      'shell::enable done',
    )
    return textResult({ enabled })
  })

  wrap(listRunToolsTool, async (_args, ctx) => {
    const requestId = ctx.requestId
    log.info({ requestId, event: 'list_tools.start' }, 'shell::list start')
    const t0 = Date.now()
    const surf = ctx.toolSurface ?? surface
    if (!surf) {
      return textResult({ error: 'no run tool surface' }, true)
    }
    const r = textResult(surf.statusSnapshot())
    log.info({ requestId, event: 'list_tools.done', ms: Date.now() - t0 }, 'shell::list done')
    return r
  })
}

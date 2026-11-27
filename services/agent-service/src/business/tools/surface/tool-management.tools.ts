// 本轮工具管理：register_tool（动态 shell 工具）/ disable_tools / enable_tools。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { isBuiltinToolDef } from './run-tool-surface'
import type { WorkspaceSettingsService } from '../../settings/workspace-settings.service'
import type { SshRemoteService } from '../../remote/ssh-remote.service'
import { buildProxyEnv, runCommandInToolContext } from '../host/run-command-in-context'
import { shellApprovalRequiredResult } from '../host/shell-approval-result'
import type { SessionToolDisableStore } from './session-tool-disables'
import { isReadImageToolName, READ_IMAGE_TOOL_NAME } from './session-tool-disables'
import { layerLogger } from '../../../shared/logger'

const log = layerLogger('tool-management', 'tool', 'basic')

const DYNAMIC_PLUGIN_ID = 'runtime:dynamic'
const DYNAMIC_PLUGIN_NAME = 'Dynamic'

/** 不可被 disable_tools 关掉的元工具 */
export const PROTECTED_TOOL_NAMES = new Set([
  'shell::register',
  'shell::disable',
  'shell::enable',
  'shell::list',
  'misc::ask_human',
  'ui::present',
  'tool::load',
  'tool::search',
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
        description: 'bash 命令模板，如 echo {{message}}',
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
  settings: WorkspaceSettingsService,
  remote?: SshRemoteService,
  disableStore?: SessionToolDisableStore,
): void {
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
      if (callCtx.toolSurface?.isDisabled(name)) {
        return textResult({ error: 'tool disabled for this run', name }, true)
      }
      const command = applyTemplate(commandTemplate, callArgs)
      const decision = await settings.evaluateShellCommand(command, undefined, {
        workspaceRootOverride: callCtx.remoteWorkspaceRoot ?? callCtx.sandboxRoot,
        writableRoots: callCtx.remoteWorkspaceRoot
          ? [callCtx.remoteWorkspaceRoot]
          : callCtx.writableRoots,
        bypassBlacklist: Boolean(callCtx.bypassShellBlacklist),
      })
      if (!decision.ok) {
        // 与 shell::exec 一样：黑名单命中先回审批标记，用户批准后带 bypassShellBlacklist
        // 重试。只回 isError 等于把一条能跑的命令永久封死，用户也没有越权入口。
        if (
          decision.kind === 'blacklist' &&
          decision.matchedRule &&
          !callCtx.bypassShellBlacklist
        ) {
          return shellApprovalRequiredResult(command, decision.matchedRule, decision.reason)
        }
        return textResult({ error: decision.reason, command }, true)
      }
      try {
        const result = await runCommandInToolContext({
          command,
          cwd: decision.cwd,
          ctx: callCtx,
          remote,
          env: buildProxyEnv(callCtx.shellProxy),
        })
        return textResult(
          {
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            command,
            ...(result.remoteTargetId ? { remoteTargetId: result.remoteTargetId } : {}),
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
    const advertised = ctx.toolSurface?.advertise([name]) ?? []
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
    if (!ctx.toolSurface) {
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
      ctx.toolSurface.disable(resolved)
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
    if (!ctx.toolSurface) {
      return textResult({ error: 'no run tool surface' }, true)
    }
    const names = collectNames(args)
    const enabled =
      names.length === 0
        ? ctx.toolSurface.enableAll()
        : ctx.toolSurface.enable(names.map((n) => resolveDisableName(registry, n) ?? n))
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
    if (!ctx.toolSurface) {
      return textResult({ error: 'no run tool surface' }, true)
    }
    const r = textResult(ctx.toolSurface.statusSnapshot())
    log.info({ requestId, event: 'list_tools.done', ms: Date.now() - t0 }, 'shell::list done')
    return r
  })
}

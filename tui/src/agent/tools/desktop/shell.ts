import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { registerShellExecTool } from '../shell-exec.js'
import { jsonResult, textResult } from '../_result.js'
import { runShell } from '../../run-shell.js'
import { SHELL_APPROVAL_REQUIRED, evaluateShellPolicy } from '../../shell-policy.js'
import { resolveShellTarget } from '../../shell-target.js'

export function registerDesktopShellTools(registry: ToolRegistry, ports: DesktopToolPorts): void {
  registerShellExecTool(registry, ports.shellPolicy)

  // Wrap shell::exec to inject proxy env when set — replace handler after register.
  const existing = registry.get('shell::exec')
  if (existing) {
    const inner = existing.handler
    registry.upsert(existing.definition, async (args, ctx) => {
      const proxy = ports.shellProxy.get()
      if (!proxy) return inner(args, ctx)
      const command = typeof args.command === 'string' ? args.command : ''
      const decision = evaluateShellPolicy(command, ports.shellPolicy, {
        bypassBlacklist: ctx.bypassShellBlacklist,
        flavor: resolveShellTarget().flavor,
      })
      if (!decision.ok) {
        if (decision.kind === 'blacklist' && decision.matchedRule && !ctx.bypassShellBlacklist) {
          return jsonResult({
            [SHELL_APPROVAL_REQUIRED]: true,
            command,
            matchedRule: decision.matchedRule,
            reason: decision.reason,
          })
        }
        return textResult(decision.reason, true)
      }
      const cwd = typeof args.cwd === 'string' ? args.cwd : undefined
      const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined
      const result = await runShell({
        command,
        cwd: cwd ?? ports.workspaceRoot,
        timeoutMs,
        signal: ctx.signal,
        env: {
          HTTP_PROXY: proxy,
          HTTPS_PROXY: proxy,
          ALL_PROXY: proxy,
          http_proxy: proxy,
          https_proxy: proxy,
          all_proxy: proxy,
        },
      })
      return jsonResult(result, (result.exitCode ?? 1) !== 0)
    })
  }

  registry.upsert(
    {
      name: 'shell::set_proxy',
      description: '设置/清除工作区级 shell 代理（注入 HTTP(S)_PROXY）。传空 url 清除。',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string' } },
      },
      source: 'builtin',
      category: 'shell',
    },
    async (args) => {
      const url = typeof args.url === 'string' ? args.url : ''
      ports.shellProxy.set(url || null)
      return jsonResult({ ok: true, url: ports.shellProxy.get() })
    },
  )

  registry.upsert(
    {
      name: 'shell::register',
      description: '注册具名 shell 快捷命令（desktop 本机会话级）。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          command: { type: 'string' },
        },
        required: ['name', 'command'],
      },
      source: 'builtin',
      category: 'shell',
    },
    async (args) => {
      const name = String(args.name ?? '').trim()
      const command = String(args.command ?? '')
      if (!name) return textResult('name required', true)
      ports.shellCommands.register(name, command)
      return jsonResult({ ok: true, name, command })
    },
  )

  registry.upsert(
    {
      name: 'shell::list',
      description: '列出已注册的 shell 快捷命令与已禁用工具名。',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
      category: 'shell',
    },
    async () =>
      jsonResult({
        commands: ports.shellCommands.list(),
        disabled: ports.disables.list(),
        proxy: ports.shellProxy.get(),
      }),
  )

  registry.upsert(
    {
      name: 'shell::disable',
      description: '禁用本会话 tools 广告中的工具名。',
      inputSchema: {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string' } },
          name: { type: 'string' },
        },
      },
      source: 'builtin',
      category: 'shell',
    },
    async (args) => {
      const names = Array.isArray(args.names)
        ? args.names.map(String)
        : args.name
          ? [String(args.name)]
          : []
      if (names.length === 0) return textResult('names or name required', true)
      ports.disables.disable(names)
      return jsonResult({ ok: true, disabled: ports.disables.list() })
    },
  )

  registry.upsert(
    {
      name: 'shell::enable',
      description: '重新启用此前禁用的工具；空则启用全部。',
      inputSchema: {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string' } },
          name: { type: 'string' },
        },
      },
      source: 'builtin',
      category: 'shell',
    },
    async (args) => {
      const names = Array.isArray(args.names)
        ? args.names.map(String)
        : args.name
          ? [String(args.name)]
          : []
      ports.disables.enable(names)
      return jsonResult({ ok: true, disabled: ports.disables.list() })
    },
  )
}

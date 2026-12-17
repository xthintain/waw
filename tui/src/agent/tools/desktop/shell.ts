import type { ToolRegistry } from '../../tool-registry.js'
import { DEFAULT_TASKS } from '../../../config/index.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { registerShellExecTool } from '../shell-exec.js'
import { jsonResult, textResult } from '../_result.js'
import { runShell } from '../../run-shell.js'
import { execShellWithBudget } from '../shell-budget.js'
import { SHELL_APPROVAL_REQUIRED, evaluateShellPolicy } from '../../shell-policy.js'
import { resolveShellTarget } from '../../shell-target.js'
import { nativeToolRuntimeMode } from './native-runtime.js'
import { resolvePathAgainstRoots } from '../resolve-path.js'
import { getRemoteWorkspace } from '../../session-workspace.js'

/** Meta tools the model must not be able to switch off (aligned with web). */
const PROTECTED_TOOL_NAMES = new Set([
  'shell::register',
  'shell::disable',
  'shell::enable',
  'shell::list',
  'misc::ask_human',
  'ui::present',
  'tool::load',
  'tool::search',
])

/** `{{arg}}` substitution for dynamic shell tools (aligned with web shell::register). */
function applyTemplate(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const v = args[key]
    if (v == null) return ''
    return String(v)
  })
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

export function registerDesktopShellTools(registry: ToolRegistry, ports: DesktopToolPorts): void {
  // The budget runtime is handed in here, not read from the config inside the
  // handler: a test can then register a shell with no tasks at all and keep the
  // old blocking behaviour.
  const nativeShell = ports.nativeShell
  const runtime = ports.tasks
    ? {
        tasks: ports.tasks,
        foregroundMs: (ports.config.tasks ?? DEFAULT_TASKS).foregroundMs,
        ...(nativeShell && nativeToolRuntimeMode() === 'rust' && nativeShell.available()
          ? {
              spawnJob: (options: Parameters<typeof nativeShell.spawn>[0]) =>
                nativeShell.spawn(options),
            }
          : {}),
      }
    : undefined
  registerShellExecTool(registry, ports.shellPolicy, runtime)

  // Wrap shell::exec to inject proxy env when set — replace handler after register.
  const existing = registry.get('shell::exec')
  if (existing) {
    const inner = existing.handler
    // Append to the tool's own description instead of replacing it. The earlier
    // copy restated the shell rules by hand and silently dropped the
    // foreground-budget/background paragraph — so every desktop session was
    // told about proxies and not about the 2-minute detach.
    const definition = {
      ...existing.definition,
      description: `${existing.definition.description ?? ''} 已设置 shell 代理时自动注入 HTTP(S)_PROXY/NO_PROXY 环境变量。`,
      usage: `${existing.definition.usage ?? ''} 绑定远程目标时在远端执行。已设置 shell 代理（shell::set_proxy）时自动走代理。`,
    }
    registry.upsert(definition, async (args, ctx) => {
      const proxy = ports.shellProxy.get()
      // The conversation's binding is live: a project switch reaches the next
      // call, while a concurrent chat keeps its own root.
      const root = ports.rootFor(ctx.sessionId)
      // SEC-014: a remote-bound conversation must NEVER take this local proxy
      // path. The inner handler routes the command through the remote agent
      // (and refuses when that transport is missing); running
      // `execShellWithBudget` here would execute on the local machine with the
      // local root instead. Proxy env is local-only, so it is simply not
      // injected for remote commands — never let it redirect them locally.
      if (getRemoteWorkspace(ctx.sessionId) || !proxy.url) {
        return inner(args, { ...ctx, workspaceRoot: root })
      }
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
      const rawCwd = typeof args.cwd === 'string' ? args.cwd : undefined
      let cwd = root
      if (rawCwd) {
        const resolved = resolvePathAgainstRoots(root, rawCwd)
        if (!resolved.ok) return textResult(resolved.reason, true)
        cwd = resolved.path
      }
      const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined
      const env: Record<string, string> = {
        HTTP_PROXY: proxy.url,
        HTTPS_PROXY: proxy.url,
        ALL_PROXY: proxy.url,
        http_proxy: proxy.url,
        https_proxy: proxy.url,
        all_proxy: proxy.url,
      }
      if (proxy.noProxy) {
        env.NO_PROXY = proxy.noProxy
        env.no_proxy = proxy.noProxy
      }
      // Same budget path as the unwrapped built-in: a proxy-enabled session must
      // not lose the 2-minute detach that every other session has.
      const { execution, isError } = await execShellWithBudget(
        {
          command,
          cwd: cwd ?? root,
          ...(timeoutMs != null ? { timeoutMs } : {}),
          background: args.background === true,
          signal: ctx.signal,
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          ...(ctx.origin ? { origin: ctx.origin } : {}),
          env,
        },
        runtime,
      )
      return { content: [{ type: 'text', text: JSON.stringify(execution, null, 2) }], isError }
    })
  }

  registry.upsert(
    {
      name: 'shell::set_proxy',
      description:
        '设置/清除工作区级 shell 代理。传 url 后所有 shell::exec / shell::register 命令自动注入 HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY 环境变量走代理；传空 url 或省略 url 即清除代理。',
      inputSchema: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description:
              '代理地址，如 http://127.0.0.1:7890 / socks5://127.0.0.1:1080。传空字符串即关闭代理。',
          },
          noProxy: {
            type: 'string',
            description: '可选：不走代理的主机，逗号分隔，如 localhost,127.0.0.1',
          },
        },
        required: [],
      },
      usage: '设置 shell 代理：传 url 生效于后续 shell 命令；传空 url 清除；noProxy 可选。',
      source: 'builtin',
      category: 'shell',
    },
    async (args, ctx) => {
      // A remote-bound session executes on another host; a local shell proxy
      // has no meaning there and must not be set up to steer later commands.
      if (getRemoteWorkspace(ctx.sessionId)) {
        return textResult(
          '当前会话绑定远端工作区，本机 shell 代理不适用于远端命令（未修改代理设置）。',
          true,
        )
      }
      const url = typeof args.url === 'string' ? args.url.trim() : ''
      const noProxy = typeof args.noProxy === 'string' ? args.noProxy.trim() : ''
      ports.shellProxy.set({ url: url || null, noProxy: noProxy || null })
      return jsonResult({
        ok: true,
        proxy: ports.shellProxy.get(),
        message: url ? `shell proxy set to ${url}` : 'shell proxy cleared',
      })
    },
  )

  // Dynamic tool with a shell template — the web contract, implemented in-process.
  registry.upsert(
    {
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
        '同一个外部命令这轮要反复跑、参数可模板化时注册成工具；一次性的命令直接用 shell::exec。',
      source: 'builtin',
      category: 'shell',
    },
    async (args, ctx) => {
      // SEC-014: shell::register installs a template that runs through local
      // `runShell`. A conversation confined to a remote host must not gain a
      // local execution path through it.
      if (getRemoteWorkspace(ctx.sessionId)) {
        return textResult(
          '当前会话绑定远端工作区，不能注册在本机执行的 shell 模板工具；请直接使用 shell::exec 在远端执行。',
          true,
        )
      }
      const name = sanitizeToolName(String(args.name ?? ''))
      const description = String(args.description ?? '').trim()
      const commandTemplate = String(args.commandTemplate ?? '').trim()
      if (!name) return textResult('invalid name (lowercase letter first, [a-z0-9_])', true)
      if (!description) return textResult('description is required', true)
      if (!commandTemplate) return textResult('commandTemplate is required', true)
      if (registry.get(name)) return textResult(`tool already exists: ${name}`, true)
      const schema =
        args.inputSchema && typeof args.inputSchema === 'object'
          ? (args.inputSchema as Record<string, unknown>)
          : { type: 'object', properties: {} }
      registry.upsert(
        {
          name,
          description,
          inputSchema: {
            type: 'object',
            properties: (schema.properties as Record<string, unknown> | undefined) ?? {},
            ...(Array.isArray(schema.required) ? { required: schema.required as string[] } : {}),
          },
          source: 'plugin',
          category: 'dynamic',
        },
        async (callArgs, callCtx) => {
          // Checked at CALL time, not only registration: the registry is
          // process-wide, so a tool registered from a local conversation could
          // otherwise be invoked while a remote-bound conversation runs.
          if (getRemoteWorkspace(callCtx.sessionId)) {
            return textResult(
              '当前会话绑定远端工作区，不能在本机执行 shell::register 模板工具；请改用 shell::exec（远端执行）。',
              true,
            )
          }
          const command = applyTemplate(commandTemplate, callArgs)
          const decision = evaluateShellPolicy(command, ports.shellPolicy, {
            bypassBlacklist: callCtx.bypassShellBlacklist,
            flavor: resolveShellTarget().flavor,
          })
          if (!decision.ok) {
            if (
              decision.kind === 'blacklist' &&
              decision.matchedRule &&
              !callCtx.bypassShellBlacklist
            ) {
              return jsonResult({
                [SHELL_APPROVAL_REQUIRED]: true,
                command,
                matchedRule: decision.matchedRule,
                reason: decision.reason,
              })
            }
            return textResult(decision.reason, true)
          }
          const result = await runShell({
            command,
            cwd: ports.rootFor(callCtx.sessionId),
            signal: callCtx.signal,
          })
          if ((result.exitCode ?? 1) !== 0) {
            return jsonResult(
              {
                command,
                exitCode: result.exitCode,
                stderr: result.stderr,
                stdout: result.stdout,
              },
              true,
            )
          }
          return jsonResult({
            command,
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
          })
        },
      )
      // A runtime tool is source='plugin'; the surface only advertises plugin
      // tools that have been admitted, so admit it for this run.
      ctx.toolSurface?.advertise([name])
      return jsonResult({ ok: true, name, description })
    },
  )

  registry.upsert(
    {
      name: 'shell::list',
      description: '列出本轮工具广告状态：enabled / disabled / advertised 扩展工具。',
      inputSchema: { type: 'object', properties: {} },
      usage:
        '某个扩展工具明明注册了却调不到时先查这里：看它是被 shell::disable 了，还是本轮没进 advertised（externa 才是实际可用的外部工具）；内置工具不走广告面。',
      source: 'builtin',
      category: 'shell',
    },
    async (_args, ctx) => {
      if (ctx.toolSurface) return jsonResult(ctx.toolSurface.statusSnapshot())
      // Direct handler invocation (tests / no run surface): report what we know.
      return jsonResult({
        disabled: ports.disables.list(),
        advertised: registry
          .list()
          .filter((t) => t.source !== 'builtin')
          .map((t) => t.name)
          .sort(),
        builtins: registry
          .list()
          .filter((t) => t.source === 'builtin')
          .map((t) => t.name)
          .sort(),
        externa: [],
      })
    },
  )

  registry.upsert(
    {
      name: 'shell::disable',
      description:
        '临时禁用本会话 tools 广告中的工具（仍注册但不出现在 tools[]，调用会失败）。禁用 workspace::read_image 时用户发图不再 OCR，改为直送聊天模型。不可禁用 register_tool/disable_tools/enable_tools/human_input 等元工具。',
      inputSchema: {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string' } },
          name: { type: 'string' },
        },
      },
      usage: '禁用本会话工具广告。关掉 workspace::read_image 时 OCR 一并关闭。不可禁用元工具。',
      source: 'builtin',
      category: 'shell',
    },
    async (args, ctx) => {
      const names = Array.isArray(args.names)
        ? args.names.map(String)
        : args.name
          ? [String(args.name)]
          : []
      if (names.length === 0) return textResult('names or name required', true)
      const skipped: Array<{ name: string; reason: string }> = []
      const accepted: string[] = []
      for (const n of names) {
        if (PROTECTED_TOOL_NAMES.has(n)) {
          skipped.push({ name: n, reason: 'protected meta tool' })
          continue
        }
        if (!registry.get(n)) {
          skipped.push({ name: n, reason: 'unknown tool' })
          continue
        }
        accepted.push(n)
      }
      for (const n of accepted) ctx.toolSurface?.disable(n)
      ports.disables.disable(accepted)
      return jsonResult({
        disabled: ctx.toolSurface?.statusSnapshot().disabled ?? ports.disables.list(),
        skipped,
      })
    },
  )

  registry.upsert(
    {
      name: 'shell::enable',
      description:
        '重新启用此前 disable_tools 禁用的工具。传 names 或 name；空则启用全部已禁用项。启用 read_image 后用户发图恢复自动 OCR。',
      inputSchema: {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string' } },
          name: { type: 'string' },
        },
      },
      usage: '重新启用此前禁用的工具；传 names/name，空则启用全部。',
      source: 'builtin',
      category: 'shell',
    },
    async (args, ctx) => {
      const names = Array.isArray(args.names)
        ? args.names.map(String)
        : args.name
          ? [String(args.name)]
          : []
      if (names.length === 0) ctx.toolSurface?.enableAll()
      else ctx.toolSurface?.enable(names)
      ports.disables.enable(names)
      return jsonResult({ enabled: names.length === 0 ? 'all' : names })
    },
  )
}

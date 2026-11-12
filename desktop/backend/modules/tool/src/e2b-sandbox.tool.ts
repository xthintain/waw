// e2b_sandbox：自托管 E2B 沙箱工具。让 agent 在隔离沙箱里执行命令/文件操作/生命周期管理，
// 做安全测试而不影响整体系统。复用现有 ToolContext（signal/sandboxRoot）+ HITL（shell 黑名单）。
// 连接：经 E2bSandboxConnector 连接自托管 E2B（按需连接 + 休眠 resume），配置读 env。
// 连接器可注入（单测 mock）。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { SHELL_APPROVAL_REQUIRED } from '@desktop/settings/shell-policy'
import {
  E2bSandboxConnector,
  loadE2bSandboxConfig,
  realE2bSandboxFactory,
  type E2bSandboxConfig,
  type SandboxFactory,
} from './e2b-sandbox.connector'
import { E2bSandboxHistoryStore } from './e2b-sandbox-history.store'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('e2b-sandbox', 'tool', 'basic')

/** e2b_sandbox 子操作 */
export const E2B_ACTIONS = [
  'run_command',
  'write_file',
  'read_file',
  'list',
  'kill',
  'connect',
  'get_config',
  'list_history',
  'connect_from_history',
] as const

/**
 * SDK Sandbox 的轻量抽象：只需工具用到的成员，便于单测注入 mock。
 * 与 `e2b` 包的 Sandbox 结构兼容（commands.run / files.write / files.read / kill / sandboxId）。
 */
export interface SandboxLike {
  sandboxId: string
  commands: {
    run(
      cmd: string,
      opts?: {
        cwd?: string
        timeoutMs?: number
        user?: string
        envs?: Record<string, string>
      },
    ): Promise<{
      stdout: string
      stderr: string
      exitCode?: number
    }>
  }
  files: {
    write(path: string, data: string): Promise<unknown>
    read(path: string): Promise<string>
  }
  kill(): Promise<unknown>
}

export const e2bSandboxTool: ToolDefinition = {
  name: 'sandbox::e2b',
  description:
    '在内部隔离 E2B 沙箱中执行命令/文件操作/生命周期管理，做安全测试而不影响整体系统。action 可选：run_command（执行命令）、write_file / read_file（沙箱文件系统）、list（沙箱信息）、kill（销毁沙箱）、connect（设置连接地址，支持局域网自托管）、get_config（查看当前连接配置）。run_command 受 shell 黑名单约束，命中会弹窗请求批准。',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [...E2B_ACTIONS],
        description: '要执行的子操作',
      },
      command: { type: 'string', description: 'run_command：要在沙箱内执行的命令' },
      path: { type: 'string', description: 'write_file/read_file：沙箱内文件路径' },
      data: { type: 'string', description: 'write_file：要写入的内容' },
      cwd: { type: 'string', description: 'run_command：工作目录（可选）' },
      timeoutMs: { type: 'number', description: 'run_command：超时毫秒（可选）' },
      user: { type: 'string', description: 'run_command：以指定用户执行（可选）' },
      envs: {
        type: 'object',
        description: 'run_command：附加环境变量（可选）',
        additionalProperties: { type: 'string' },
      },
      apiUrl: {
        type: 'string',
        description: 'connect：E2B API 地址（如 http://192.168.1.10:3000）',
      },
      sandboxUrl: {
        type: 'string',
        description: 'connect：沙箱地址（如 http://192.168.1.10:49983）',
      },
      apiKey: { type: 'string', description: 'connect：API key（可选）' },
      domain: { type: 'string', description: 'connect：域名（可选）' },
      template: { type: 'string', description: 'connect：模板名（可选，默认 base）' },
      debug: { type: 'boolean', description: 'connect：是否 debug 直连本地 envd（可选）' },
      id: { type: 'string', description: 'connect_from_history：历史记录 id' },
      sandboxId: { type: 'string', description: 'connect_from_history：按 sandboxId 复用' },
    },
    required: ['action'],
  },
  usage:
    '在内部隔离 E2B 沙箱中执行命令/文件操作/生命周期管理，做安全测试。action：run_command/write_file/read_file/list/kill/connect/get_config 等。',
  source: 'builtin',
}

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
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
        text: JSON.stringify({
          [SHELL_APPROVAL_REQUIRED]: true,
          command,
          matchedRule,
          reason,
        }),
      },
    ],
    isError: false,
  }
}

/** 构建 handler：connector 可注入（单测传 fake connector），缺省用自托管连接器。 */
export function createE2bSandboxHandler(
  settings: WorkspaceSettingsService,
  connector: E2bSandboxConnector = new E2bSandboxConnector(realE2bSandboxFactory()),
  history: E2bSandboxHistoryStore = new E2bSandboxHistoryStore(),
): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const action = String(args.action ?? '').trim()
    log.info(
      { requestId, event: 'e2b_sandbox.start', action: action || undefined },
      'sandbox::e2b start',
    )
    const t0 = Date.now()
    if (!action || !(E2B_ACTIONS as readonly string[]).includes(action)) {
      log.warn(
        {
          requestId,
          event: 'e2b_sandbox.failed',
          ms: Date.now() - t0,
          action: action || undefined,
          reason: 'invalid action',
        },
        'sandbox::e2b invalid action',
      )
      return textResult(`action 必须为 ${E2B_ACTIONS.join(' | ')}`, true)
    }

    // run_command 先过 shell 黑名单（复用 shell_exec 策略）
    if (action === 'run_command') {
      const command = String(args.command ?? '').trim()
      if (!command) return textResult('command is required', true)
      const decision = await settings.evaluateShellCommand(command, undefined, {
        bypassBlacklist: Boolean(ctx.bypassShellBlacklist),
        workspaceRootOverride: ctx.sandboxRoot,
        writableRoots: ctx.writableRoots,
      })
      if (!decision.ok) {
        if (decision.kind === 'blacklist' && decision.matchedRule && !ctx.bypassShellBlacklist) {
          log.warn(
            {
              requestId,
              event: 'e2b_sandbox.failed',
              ms: Date.now() - t0,
              action,
              reason: 'approval required',
            },
            'sandbox::e2b run_command approval required',
          )
          return approvalRequiredResult(command, decision.matchedRule, decision.reason)
        }
        log.warn(
          {
            requestId,
            event: 'e2b_sandbox.failed',
            ms: Date.now() - t0,
            action,
            reason: decision.reason,
          },
          'sandbox::e2b run_command rejected',
        )
        return textResult(decision.reason, true)
      }
    }

    try {
      let result: CallToolResult
      switch (action) {
        case 'run_command': {
          const command = String(args.command ?? '').trim()
          const r = await connector.run(command, {
            ...(args.cwd ? { cwd: String(args.cwd) } : {}),
            ...(typeof args.timeoutMs === 'number' ? { timeoutMs: args.timeoutMs } : {}),
            ...(args.user ? { user: String(args.user) } : {}),
            ...(args.envs && typeof args.envs === 'object'
              ? { envs: args.envs as Record<string, string> }
              : {}),
          })
          const payload = {
            sandboxId: connector.currentSandboxId,
            exitCode: r.exitCode,
            stdout: r.stdout,
            stderr: r.stderr,
            ...(ctx.bypassShellBlacklist ? { shellApproved: true as const } : {}),
          }
          const isError = r.exitCode !== 0 && r.exitCode !== null
          result = textResult(payload, isError)
          break
        }
        case 'write_file': {
          const path = String(args.path ?? '').trim()
          if (!path) return textResult('path is required', true)
          await connector.writeFile(path, String(args.data ?? ''))
          result = textResult({ sandboxId: connector.currentSandboxId, path, wrote: true })
          break
        }
        case 'read_file': {
          const path = String(args.path ?? '').trim()
          if (!path) return textResult('path is required', true)
          const data = await connector.readFile(path)
          result = textResult({ sandboxId: connector.currentSandboxId, path, data })
          break
        }
        case 'list':
          result = textResult(await connector.info())
          break
        case 'kill':
          await connector.kill()
          result = textResult({ sandboxId: connector.currentSandboxId, killed: true })
          break
        case 'connect': {
          const patch: Record<string, unknown> = {}
          if (args.apiUrl !== undefined) patch.apiUrl = String(args.apiUrl)
          if (args.sandboxUrl !== undefined) patch.sandboxUrl = String(args.sandboxUrl)
          if (args.apiKey !== undefined) patch.apiKey = String(args.apiKey)
          if (args.domain !== undefined) patch.domain = String(args.domain)
          if (args.template !== undefined) patch.template = String(args.template)
          if (typeof args.debug === 'boolean') patch.debug = args.debug
          // debug 模式且未显式给 URL 时，清空 URL 回退到本地 envd 默认（避免残留局域网地址）
          if (patch.debug === true && args.apiUrl === undefined && args.sandboxUrl === undefined) {
            patch.apiUrl = undefined
            patch.sandboxUrl = undefined
          }
          connector.updateConfig(patch)
          await history.record(connector.currentConfig())
          result = textResult({ action, connected: true, config: connector.getConfig() })
          break
        }
        case 'get_config':
          result = textResult({ action, config: connector.getConfig() })
          break
        case 'list_history': {
          const items = await history.list(
            typeof args.limit === 'number' && args.limit > 0 ? args.limit : 50,
          )
          result = textResult({ action, count: items.length, items })
          break
        }
        case 'connect_from_history': {
          const id = args.id !== undefined ? String(args.id) : undefined
          const sid = args.sandboxId !== undefined ? String(args.sandboxId) : undefined
          const rec = id
            ? await history.getById(id)
            : sid
              ? await history.getBySandboxId(sid)
              : undefined
          if (!rec) {
            result = textResult({ action, error: 'history record not found' }, true)
            break
          }
          connector.updateConfig({
            apiUrl: rec.apiUrl,
            sandboxUrl: rec.sandboxUrl,
            apiKey: rec.apiKey,
            domain: rec.domain,
            template: rec.template,
            debug: rec.debug,
          })
          await history.record(connector.currentConfig())
          result = textResult({
            action,
            connected: true,
            config: connector.getConfig(),
            from: rec.id,
          })
          break
        }
        default:
          result = textResult(`unsupported action: ${action}`, true)
      }
      log.info(
        {
          requestId,
          event: 'e2b_sandbox.done',
          ms: Date.now() - t0,
          action,
          isError: Boolean(result.isError),
        },
        'sandbox::e2b done',
      )
      return result
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error(
        { requestId, event: 'e2b_sandbox.failed', ms: Date.now() - t0, action, err: msg },
        'sandbox::e2b failed',
      )
      return textResult(`e2b_sandbox ${action} 失败: ${msg}`, true)
    }
  }
}

export function registerE2bSandboxTool(
  registry: ToolRegistry,
  settings: WorkspaceSettingsService,
  connector?: E2bSandboxConnector,
  config?: E2bSandboxConfig,
  history?: E2bSandboxHistoryStore,
): void {
  const conn =
    connector ?? new E2bSandboxConnector(realE2bSandboxFactory(), config ?? loadE2bSandboxConfig())
  registry.register(
    {
      ...e2bSandboxTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createE2bSandboxHandler(settings, conn, history),
  )
}

// 供外部（如测试/装配）便捷导入
export { E2bSandboxConnector, loadE2bSandboxConfig, realE2bSandboxFactory }
export type { SandboxFactory, E2bSandboxConfig }

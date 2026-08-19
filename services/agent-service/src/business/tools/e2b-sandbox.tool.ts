// e2b_sandbox：自托管 E2B 沙箱工具。让 agent 在隔离沙箱里执行命令/文件操作/生命周期管理，
// 做安全测试而不影响整体系统。复用现有 ToolContext（signal/sandboxRoot）+ HITL（shell 黑名单）。
// 连接：经 E2bSandboxConnector 连接自托管 E2B（按需连接 + 休眠 resume），配置读 env。
// 连接器可注入（单测 mock）。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import { SHELL_APPROVAL_REQUIRED } from '../settings/shell-policy'
import {
  E2bSandboxConnector,
  loadE2bSandboxConfig,
  realE2bSandboxFactory,
  type E2bSandboxConfig,
  type SandboxFactory,
} from './e2b-sandbox.connector'

/** e2b_sandbox 子操作 */
export const E2B_ACTIONS = ['run_command', 'write_file', 'read_file', 'list', 'kill'] as const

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
  name: 'e2b_sandbox',
  description:
    '在内部隔离 E2B 沙箱中执行命令/文件操作/生命周期管理，做安全测试而不影响整体系统。action 可选：run_command（执行命令）、write_file / read_file（沙箱文件系统）、list（沙箱信息）、kill（销毁沙箱）。run_command 受 shell 黑名单约束，命中会弹窗请求批准。',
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
    },
    required: ['action'],
  },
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
): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const action = String(args.action ?? '').trim()
    if (!action || !(E2B_ACTIONS as readonly string[]).includes(action)) {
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
          return approvalRequiredResult(command, decision.matchedRule, decision.reason)
        }
        return textResult(decision.reason, true)
      }
    }

    try {
      switch (action) {
        case 'run_command': {
          const command = String(args.command ?? '').trim()
          const result = await connector.run(command, {
            ...(args.cwd ? { cwd: String(args.cwd) } : {}),
            ...(typeof args.timeoutMs === 'number' ? { timeoutMs: args.timeoutMs } : {}),
            ...(args.user ? { user: String(args.user) } : {}),
            ...(args.envs && typeof args.envs === 'object'
              ? { envs: args.envs as Record<string, string> }
              : {}),
          })
          const payload = {
            sandboxId: connector.currentSandboxId,
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            ...(ctx.bypassShellBlacklist ? { shellApproved: true as const } : {}),
          }
          const isError = result.exitCode !== 0 && result.exitCode !== null
          return textResult(payload, isError)
        }
        case 'write_file': {
          const path = String(args.path ?? '').trim()
          if (!path) return textResult('path is required', true)
          await connector.writeFile(path, String(args.data ?? ''))
          return textResult({ sandboxId: connector.currentSandboxId, path, wrote: true })
        }
        case 'read_file': {
          const path = String(args.path ?? '').trim()
          if (!path) return textResult('path is required', true)
          const data = await connector.readFile(path)
          return textResult({ sandboxId: connector.currentSandboxId, path, data })
        }
        case 'list':
          return textResult(await connector.info())
        case 'kill':
          await connector.kill()
          return textResult({ sandboxId: connector.currentSandboxId, killed: true })
        default:
          return textResult(`unsupported action: ${action}`, true)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return textResult(`e2b_sandbox ${action} 失败: ${msg}`, true)
    }
  }
}

export function registerE2bSandboxTool(
  registry: ToolRegistry,
  settings: WorkspaceSettingsService,
  connector?: E2bSandboxConnector,
  config?: E2bSandboxConfig,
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
    createE2bSandboxHandler(settings, conn),
  )
}

// 供外部（如测试/装配）便捷导入
export { E2bSandboxConnector, loadE2bSandboxConfig, realE2bSandboxFactory }
export type { SandboxFactory, E2bSandboxConfig }

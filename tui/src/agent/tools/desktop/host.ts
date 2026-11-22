/**
 * `host::restart` — replace the TUI host process and reload the plugin system.
 *
 * The tool is registered only where a host supplies a `HostRestartPort`, so the
 * terminal and the stdio host never advertise a capability they cannot perform.
 *
 * The confirmation is part of the tool contract, not the model's manners: the
 * first call returns the `__waw_tool_confirm_required__` payload, the runner
 * asks the user, and only the approved re-entry reaches the port. With no HITL
 * channel the runner refuses rather than skipping the question.
 */
import type { ToolRegistry } from '../../tool-registry.js'
import type { HostRestartPort } from '../../desktop-ports/types.js'
import { textResult } from '../_result.js'
import { toolConfirmRequiredResult } from '../../approval.js'

export const HOST_RESTART_TOOL = 'host::restart'

/**
 * Shown in the HITL dialog. English, like the rest of the interface copy — this
 * is the one prompt where approving something irreversible has to be read.
 */
export const HOST_RESTART_CONFIRM_PROMPT =
  'Restart the TUI host and plugin system? This stops the current turn, reloads ' +
  'plugin files, MCP servers and the tool catalog, and wakes this conversation ' +
  'again once the new host is listening. Running background tasks will be lost.'

export function registerDesktopHostTools(registry: ToolRegistry, port: HostRestartPort): void {
  registry.upsert(
    {
      name: HOST_RESTART_TOOL,
      description:
        '重启 TUI 宿主进程并重新加载插件系统（插件文件、MCP 服务器、工具目录）。会中断当前这一轮，' +
        '新宿主就绪后自动把重启结果交回本会话并唤醒模型继续。',
      inputSchema: {
        type: 'object',
        properties: {
          reason: {
            type: 'string',
            description: '为什么要重启（写入宿主日志与唤醒报告，便于之后追溯）',
          },
        },
      },
      usage:
        '只在插件/宿主配置或工具目录需要重新装载、且没有别的会话或后台任务在跑时使用。' +
        '调用必须经用户确认；成功后宿主会重启，你会在本会话里收到重启报告并继续回答，' +
        '不要重复调用或猜测结果。',
      source: 'builtin',
      category: 'host',
    },
    async (args, ctx) => {
      // Without a conversation there is nobody to wake, and the restart would be
      // a pure interruption.
      if (!ctx.sessionId) {
        return textResult('当前没有会话，无法确定重启后要唤醒哪个对话。', true)
      }
      // `confirmApproved` — never a blacklist override: overriding `toolBlacklist`
      // is a different question from "restart the host now".
      if (!ctx.confirmApproved) {
        return toolConfirmRequiredResult(HOST_RESTART_TOOL, HOST_RESTART_CONFIRM_PROMPT)
      }
      const reason = typeof args.reason === 'string' ? args.reason.trim() : ''
      const refused = await port.restart({
        sessionId: ctx.sessionId,
        requestId: ctx.requestId,
        ...(reason ? { reason } : {}),
      })
      // A successful restart never resolves: the process is on its way out.
      return textResult(refused.reason, true)
    },
  )
}

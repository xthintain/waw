// 复制自 agent-service@8cce5c34 business/tools/tool-executor.ts（fork）。
// 剪除：code-guard-hooks 整段（runCodeGuardHooks/applyHookReports，TUI v1 无代码守卫）；
// PluginHubService 以最小接口 PluginHubLike 注入（Task 7 的 PluginHubService 满足结构）。
import type { CallToolResult } from '@waw/shared-types'
import { layerLogger } from '../../logging/index.js'
import { stripActionDescription } from './action-description.js'
import type { RegisteredTool, ToolContext, ToolRegistry } from './registry.js'

/** pino Logger（TUI 不直接依赖 pino，从 layerLogger 推导） */
type Logger = ReturnType<typeof layerLogger>

/** 插件 Hub 最小接口：ensureToolAvailable 执行前拉起 + 外部调用打点（Task 7 实现）。 */
export interface PluginHubLike {
  ensureToolAvailable(name: string): Promise<void>
  noteExternalCallStart(pluginId?: string): void
  noteExternalCallEnd(pluginId?: string): void
  recordToolUse(pluginId?: string): void
}

/**
 * 与 AbortSignal 竞速：signal 触发时立即以中断错误返回，
 * 从而让「停止」对尚未感知 signal 的任意工具 handler 也能立刻生效，
 * 不再傻等工具自然结束（工具底层若仍阻塞则留在后台自行超时，但不阻塞对话收尾）。
 */
export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal || signal.aborted) {
    if (signal?.aborted) {
      return Promise.reject(new Error('interrupted by user'))
    }
    return promise
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new Error('interrupted by user'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}

export class ToolExecutor {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly log: Logger,
    private readonly pluginHub?: PluginHubLike,
  ) {}

  async call(name: string, args: unknown, ctx: ToolContext): Promise<CallToolResult> {
    if (ctx.toolSurface?.isDisabled(name)) {
      return {
        content: [{ type: 'text', text: `tool disabled for this run: ${name}` }],
        isError: true,
      }
    }
    const tool = this.registry.get(name) ?? (await this.lookupAfterEnsure(name))
    if (!tool) {
      this.log.warn(
        { requestId: ctx.requestId, tool: name, layer: 'tool', event: 'tool.lookup.miss' },
        'tool not found',
      )
      return { content: [{ type: 'text', text: `tool not found: ${name}` }], isError: true }
    }
    const pluginId = tool.definition.pluginId
    const t0 = Date.now()
    this.log.info(
      { requestId: ctx.requestId, tool: name, args, layer: 'tool', event: 'tool.exec.start' },
      'tool_call start',
    )
    this.pluginHub?.noteExternalCallStart(pluginId)
    try {
      const result = await raceWithAbort(
        tool.handler(stripActionDescription(args as Record<string, unknown>), ctx),
        ctx.signal,
      )
      if (!result.isError) {
        this.pluginHub?.recordToolUse(tool.definition.pluginId)
      }
      this.log.info(
        {
          requestId: ctx.requestId,
          tool: name,
          ms: Date.now() - t0,
          isError: result.isError ?? false,
          success: !(result.isError ?? false),
          layer: 'tool',
          event: 'tool.exec.done',
        },
        'tool_call done',
      )
      return result
    } catch (err) {
      // 停止触发的中断：如实上抛，由 agent-runner 统一转入 interrupted 收尾
      if (ctx.signal?.aborted) {
        throw err
      }
      const msg = err instanceof Error ? err.message : String(err)
      this.log.error(
        {
          requestId: ctx.requestId,
          tool: name,
          err: msg,
          ms: Date.now() - t0,
          success: false,
          layer: 'tool',
          event: 'tool.exec.failed',
        },
        'tool_call failed',
      )
      return { content: [{ type: 'text', text: `tool error: ${msg}` }], isError: true }
    } finally {
      this.pluginHub?.noteExternalCallEnd(pluginId)
    }
  }

  private async lookupAfterEnsure(name: string): Promise<RegisteredTool | undefined> {
    if (!this.pluginHub) return undefined
    try {
      await this.pluginHub.ensureToolAvailable(name)
    } catch {
      return undefined
    }
    return this.registry.get(name)
  }
}

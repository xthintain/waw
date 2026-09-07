// 复制自 agent-service@8cce5c34 business/tools/tool-executor.ts（fork）。
// 剪除：PluginHubService（ensureToolAvailable/打点）、code-guard-hooks、toolSurface
// disable 检查（TUI v1 无插件市场/广告面）。
import type { CallToolResult } from '@waw/shared-types'
import { layerLogger } from '../../logging/index.js'
import { stripActionDescription } from './action-description.js'
import type { ToolContext, ToolRegistry } from './registry.js'

/** pino Logger（TUI 不直接依赖 pino，从 layerLogger 推导） */
type Logger = ReturnType<typeof layerLogger>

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
  ) {}

  async call(name: string, args: unknown, ctx: ToolContext): Promise<CallToolResult> {
    const tool = this.registry.get(name)
    if (!tool) {
      this.log.warn(
        { requestId: ctx.requestId, tool: name, layer: 'tool', event: 'tool.lookup.miss' },
        'tool not found',
      )
      return { content: [{ type: 'text', text: `tool not found: ${name}` }], isError: true }
    }
    const t0 = Date.now()
    this.log.info(
      { requestId: ctx.requestId, tool: name, args, layer: 'tool', event: 'tool.exec.start' },
      'tool_call start',
    )
    try {
      const result = await raceWithAbort(
        tool.handler(stripActionDescription(args as Record<string, unknown>), ctx),
        ctx.signal,
      )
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
    }
  }
}

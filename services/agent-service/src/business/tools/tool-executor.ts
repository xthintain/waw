import type { CallToolResult } from '@waw/shared-types'
import type { Logger } from 'pino'
import type { PluginHubService } from '../plugin-hub/plugin-hub.service'
import { stripActionDescription } from './tool-action-description'
import type { ToolContext, ToolRegistry } from './tool-registry'

export class ToolExecutor {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly log: Logger,
    private readonly pluginHub?: PluginHubService,
  ) {}

  async call(name: string, args: unknown, ctx: ToolContext): Promise<CallToolResult> {
    if (ctx.toolSurface?.isDisabled(name)) {
      return {
        content: [{ type: 'text', text: `tool disabled for this run: ${name}` }],
        isError: true,
      }
    }
    const tool = this.registry.get(name)
    if (!tool) {
      this.log.warn({ requestId: ctx.requestId, tool: name }, 'tool not found')
      return { content: [{ type: 'text', text: `tool not found: ${name}` }], isError: true }
    }
    const t0 = Date.now()
    this.log.info({ requestId: ctx.requestId, tool: name, args }, 'tool_call start')
    try {
      const result = await tool.handler(
        stripActionDescription(args as Record<string, unknown>),
        ctx,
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
        },
        'tool_call done',
      )
      return result
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log.error(
        { requestId: ctx.requestId, tool: name, err: msg, ms: Date.now() - t0 },
        'tool_call failed',
      )
      return { content: [{ type: 'text', text: `tool error: ${msg}` }], isError: true }
    }
  }
}

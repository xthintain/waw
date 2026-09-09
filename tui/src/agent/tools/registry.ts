// 复制自 agent-service@8cce5c34 business/tools/tool-registry.ts（fork）。
// 剪除：@nestjs/common 装饰器（普通类）；ToolContext 去 workspaceSwitchApproved /
// planApproved / cgroupPath / systemdSlice / remoteTargetId / remoteWorkspaceRoot /
// hubModelId（TUI v1 无多工作区/plan/远端）；toolSurface 已恢复（RunToolSurfaceLike）。
// ToolRegistry 即 CLI 插件接口：register(ToolDefinition, handler) 注册自定义工具。
import type { ToolDefinition } from '@waw/shared-types'
import { BUILTIN_PLUGIN_ID } from './builtin-ids.js'
import { withActionDescription } from './action-description.js'
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('tool-registry', 'tool', 'basic')

/** RunToolSurface 最小接口（避免与 run-tool-surface 循环依赖；结构兼容） */
export interface RunToolSurfaceLike {
  isDisabled(name: string): boolean
  isAdvertised(name: string): boolean
  disable(name: string): void
  enable(names: string[]): string[]
  enableAll(): string[]
  statusSnapshot(): { disabled: string[]; advertised: string[]; builtins: string[] }
  toOpenAiTools(): OpenAiTool[]
  searchBriefs(
    q: string,
    limit?: number,
  ): Array<{ name: string; brief: string; pluginId?: string; pluginName?: string }>
  detailFor(name: string): unknown
  advertise(names: string[]): string[]
}

/** 工具执行上下文：跨边界 requestId + 中断信号，透传到工具实现。 */
export interface ToolContext {
  requestId: string
  signal: AbortSignal
  /** 本轮工具广告面（执行门 isDisabled 检查；内置工具始终可见）。
   *  仅声明接口，避免 registry → tool-surface → registry 静态循环；
   *  实际由 RunToolSurface 实例结构兼容赋值。 */
  toolSurface?: RunToolSurfaceLike
  /** 用户已通过 HITL 批准本条 shell 命令时跳过黑名单（仅 shell::exec 使用） */
  bypassShellBlacklist?: boolean
  /** 本轮工作区根（覆盖 composition 冻结的全局根） */
  sandboxRoot?: string
  /** 当前用户标识（TUI 单机本地用户，缺省 'local'） */
  userId?: string
  sessionId?: string
  /** 可写根列表；缺省则仅 sandboxRoot / 全局根 */
  writableRoots?: string[]
  /** 当前 shell 代理设置（透传给工具上下文，shell::exec 据此注入代理 env） */
  shellProxy?: { url?: string; noProxy?: string }
}

/** 工具执行函数：接收已解析的 args 与上下文，返回 MCP 标准 CallToolResult。 */
export type ToolHandler = (
  args: Record<string, unknown>,
  ctx: ToolContext,
) => Promise<import('@waw/shared-types').CallToolResult>

export interface RegisteredTool {
  definition: ToolDefinition
  handler: ToolHandler
}

/** OpenAI tool_use 协议的 tools 数组项（function.parameters 即 inputSchema）。 */
export interface OpenAiTool {
  type: 'function'
  function: {
    name: string
    description?: string
    /** 由 llm-compat wire 层统一补 true；此处可选预声明 */
    strict?: boolean
    parameters: ToolDefinition['inputSchema']
  }
}

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>()

  register(definition: ToolDefinition, handler: ToolHandler): void {
    if (this.tools.has(definition.name)) {
      log.warn(
        { tool: definition.name, event: 'tool.register.duplicate' },
        'tool already registered',
      )
      throw new Error(`tool already registered: ${definition.name}`)
    }
    this.tools.set(definition.name, { definition, handler })
    log.info(
      { tool: definition.name, source: definition.source, event: 'tool.register' },
      'tool registered',
    )
  }

  unregister(name: string): boolean {
    const removed = this.tools.delete(name)
    log.debug({ tool: name, removed, event: 'tool.unregister' }, 'tool unregistered')
    return removed
  }

  unregisterByPluginId(pluginId: string): string[] {
    const removed: string[] = []
    for (const [name, tool] of this.tools) {
      if (tool.definition.pluginId === pluginId) {
        this.tools.delete(name)
        removed.push(name)
      }
    }
    if (removed.length) {
      log.debug(
        { pluginId, removed, event: 'tool.unregisterByPlugin' },
        'tools unregistered by plugin',
      )
    }
    return removed
  }

  listByPluginId(pluginId: string): ToolDefinition[] {
    return this.list().filter((d) => d.pluginId === pluginId)
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name)
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()].map((t) => t.definition)
  }

  /** 转为 OpenAI tool_use 协议的 tools 数组，供 LlmProvider 传给模型。 */
  toOpenAiTools(opts?: { onlyBuiltin?: boolean }): OpenAiTool[] {
    const list = opts?.onlyBuiltin
      ? this.list().filter((d) => d.source === 'builtin' || d.pluginId === BUILTIN_PLUGIN_ID)
      : this.list()
    return list.map((d) => ({
      type: 'function',
      function: {
        name: d.name,
        description: d.description,
        parameters: withActionDescription(d.inputSchema),
      },
    }))
  }
}

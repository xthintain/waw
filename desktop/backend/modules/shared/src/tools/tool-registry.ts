// ToolRegistry：harness 的工具注册中心。单一职责：注册与查找工具，不含执行逻辑。
// 工具定义遵循 MCP 标准（name + description + JSON Schema inputSchema）；
// LLM 调用侧转 OpenAI tool_use 协议（function.parameters = inputSchema）。
// 必须用 value export（不可 type-only），NestJS DI 需要运行时 class token。
import { Injectable } from '@nestjs/common'
import type { ToolDefinition } from '@desktop/shared-types'
import { withActionDescription } from './tool-action-description'
import { toolDescription } from './tool-guidance'
import { layerLogger } from '../logger'

const log = layerLogger('tool-registry', 'tool', 'basic')

/** RunToolSurface 最小接口（避免与 run-tool-surface 循环依赖；结构兼容） */
export interface RunToolSurfaceLike {
  advertise(names: string[]): string[]
  isAdvertised(name: string): boolean
  isDisabled(name: string): boolean
  disable(name: string): void
  enable(names: string[]): string[]
  enableAll(): string[]
  statusSnapshot(): { disabled: string[]; advertised: string[]; builtins: string[] }
  detailFor(name: string): import('@desktop/shared-types').ToolDefinition | null
  toOpenAiTools(): OpenAiTool[]
  searchBriefs(q: string, limit?: number): Array<{ name: string; description?: string }>
  toolsForAgent?(): import('@desktop/shared-types').ToolDefinition[]
}

/** 工具执行上下文：跨边界 requestId + 中断信号，透传到工具实现。 */
export interface ToolContext {
  requestId: string
  signal: AbortSignal
  /** 用户已通过 HITL 批准本条 shell 命令时跳过黑名单（仅 shell_exec 使用） */
  bypassShellBlacklist?: boolean
  /** 用户已通过 HITL 批准切换工作区（move_workspace / move_session / set_global） */
  workspaceSwitchApproved?: boolean
  /** 用户已通过 HITL 批准 Plan 工具（plan_create / plan_update_todo） */
  planApproved?: boolean
  /** 工作流 Run 沙箱根目录：覆盖 workspaceRoot */
  sandboxRoot?: string
  /** cgroup v2 路径，子进程 PID 写入 cgroup.procs（可写时） */
  cgroupPath?: string
  /** systemd --user 瞬时 slice：shell 经 systemd-run 进入 */
  systemdSlice?: string
  /** 当前用户（工作流存模板 / 提交 Run 需要） */
  userId?: string
  sessionId?: string
  /** 本轮工具广告面（load_tools 写入；内置工具始终可见）。
   *  仅声明接口，避免 tool-registry → run-tool-surface → tool-registry 静态循环；
   *  实际由 RunToolSurface 实例结构兼容赋值。 */
  toolSurface?: RunToolSurfaceLike
  /** 会话绑定的 SSH 远程目标 */
  remoteTargetId?: string
  remoteWorkspaceRoot?: string
  /** 多工作区：默认可写根列表；缺省则仅 sandboxRoot / 全局根 */
  writableRoots?: string[]
  /** 当前 shell 代理设置（shell::set_proxy 写入）；shell::exec 等据此注入 HTTP(S)_PROXY */
  shellProxy?: { url?: string; noProxy?: string }
  /** 本轮主对话选用的 Hub 模型条目 id（子 agent 未指定 modelId 时继承） */
  hubModelId?: string
}

/** 工具执行函数：接收已解析的 args 与上下文，返回 MCP 标准 CallToolResult。 */
export type ToolHandler = (
  args: Record<string, unknown>,
  ctx: ToolContext,
) => Promise<import('@desktop/shared-types').CallToolResult>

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

@Injectable()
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
      ? this.list().filter((d) => d.source === 'builtin' || d.pluginId === 'hub:builtin')
      : this.list()
    return list.map((d) => ({
      type: 'function',
      function: {
        name: d.name,
        description: toolDescription(d),
        parameters: withActionDescription(d.inputSchema),
      },
    }))
  }
}

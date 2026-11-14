import type { AgentRunner } from '../../agents/agent-runner'
import type { ConversationMemory } from '../../business/conversation-memory'
import type { ToolExecutor } from '../../business/tools/surface/tool-executor'
import type { ToolRegistry } from '../../business/tools/surface/tool-registry'
import type { NodeOutputs } from '../graph/types'

/** 节点执行上下文（与 registry 解耦，避免节点文件循环依赖） */
export interface NodeExecContext {
  runId: string
  sessionId: string
  userId: string
  signal: AbortSignal
  sandboxRoot: string
  cgroupPath?: string
  systemdSlice?: string
  network: 'allow' | 'deny'
  agentRunner: AgentRunner
  memory: ConversationMemory
  tools: ToolRegistry
  toolExecutor: ToolExecutor
  /** 可选：扩展工具目录按插件使用频率排序 */
  getToolUseCount?: (pluginId: string) => number
  /**
   * 构建单次 run 的 systemPrompt（workflow 运行器注入）。
   * 避免 agent 节点直接 import agents/build-agent-system-prompt 造成
   * kinds → agents → business/tools → workflow/graph → kinds 循环依赖。
   */
  buildSystemPrompt?: (opts: {
    registry: ToolRegistry
    toolSurface: import('../../business/tools/surface/run-tool-surface').RunToolSurface
    extraSystem?: string
  }) => Promise<string>
}

export type NodeExecutor = (
  resolvedInputs: Record<string, unknown>,
  ctx: NodeExecContext,
  outputs: NodeOutputs,
) => Promise<unknown[]>

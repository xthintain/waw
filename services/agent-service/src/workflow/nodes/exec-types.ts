import type { AgentRunner } from '../../agents/agent-runner'
import type { ConversationMemory } from '../../business/conversation-memory'
import type { ToolExecutor } from '../../business/tools/tool-executor'
import type { ToolRegistry } from '../../business/tools/tool-registry'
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
}

export type NodeExecutor = (
  resolvedInputs: Record<string, unknown>,
  ctx: NodeExecContext,
  outputs: NodeOutputs,
) => Promise<unknown[]>

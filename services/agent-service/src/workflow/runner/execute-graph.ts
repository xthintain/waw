import type { WorkflowPrompt, WorkflowRunStatus, WorkflowSandboxMode } from '@waw/shared-types'
import type { AgentRunner } from '../../agents/agent-runner'
import type { ConversationMemory } from '../../business/conversation-memory'
import type { ToolExecutor } from '../../business/tools/tool-executor'
import type { ToolRegistry } from '../../business/tools/tool-registry'
import { rootLogger } from '../../shared/logger'
import { resolveNodeInputs, type NodeOutputs } from '../graph/types'
import { getNodeExecutor } from '../nodes/registry'
import {
  createInitialProgress,
  markNodeCompleted,
  markNodeFailed,
  markNodeRunning,
  type ProgressSnapshot,
} from './run-progress'

const log = rootLogger.child({ module: 'execute-graph' })

export interface ExecuteGraphInput {
  runId: string
  userId: string
  sessionId: string
  prompt: WorkflowPrompt
  order: string[]
  network: 'allow' | 'deny'
  sandboxRoot: string
  cgroupPath?: string
  systemdSlice?: string
  signal: AbortSignal
  agentRunner: AgentRunner
  memory: ConversationMemory
  tools: ToolRegistry
  toolExecutor: ToolExecutor
  onProgress?: (snapshot: ProgressSnapshot) => void
  getToolUseCount?: (pluginId: string) => number
}

export interface ExecuteGraphResult {
  status: Extract<WorkflowRunStatus, 'completed' | 'failed' | 'cancelled'>
  outputs?: Record<string, unknown>
  error?: string
}

/** 图执行核：父进程 inline 与 per-run worker 共用 */
export async function executeWorkflowGraph(input: ExecuteGraphInput): Promise<ExecuteGraphResult> {
  const outputs: NodeOutputs = new Map()
  const collectedOutputs: Record<string, unknown> = {}
  let nodes = createInitialProgress(input.order, input.prompt)

  try {
    if (input.memory instanceof Object && 'hydrate' in input.memory) {
      const m = input.memory as { hydrate?: (s: string, u: string) => Promise<void> }
      await m.hydrate?.(input.sessionId, input.userId)
    }

    for (const nodeId of input.order) {
      const emitProgress = (snapshot: ProgressSnapshot): void => {
        nodes = snapshot.nodes
        input.onProgress?.(snapshot)
      }
      const failNode = (message: string): void => {
        emitProgress(markNodeFailed(nodes, nodeId, message))
      }

      if (input.signal.aborted) {
        const message = 'run cancelled or timed out'
        failNode(message)
        throw new Error(message)
      }
      const node = input.prompt[nodeId]!
      const exec = getNodeExecutor(node.class_type)

      emitProgress(markNodeRunning(nodes, nodeId))
      try {
        if (!exec) throw new Error(`no executor for ${node.class_type}`)
        const resolved = resolveNodeInputs(node.inputs as Record<string, unknown>, outputs)
        log.info({ runId: input.runId, nodeId, class_type: node.class_type }, 'node start')
        const outs = await exec(
          resolved,
          {
            runId: input.runId,
            sessionId: input.sessionId,
            userId: input.userId,
            signal: input.signal,
            sandboxRoot: input.sandboxRoot,
            cgroupPath: input.cgroupPath,
            systemdSlice: input.systemdSlice,
            network: input.network,
            agentRunner: input.agentRunner,
            memory: input.memory,
            tools: input.tools,
            toolExecutor: input.toolExecutor,
            getToolUseCount: input.getToolUseCount,
          },
          outputs,
        )
        outputs.set(nodeId, outs)
        if (node.class_type === 'Output') {
          const key =
            typeof resolved.key === 'string' && resolved.key.trim() ? resolved.key.trim() : nodeId
          collectedOutputs[key] = outs[0] ?? null
        }
        emitProgress(markNodeCompleted(nodes, nodeId))
        log.info({ runId: input.runId, nodeId }, 'node done')
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        failNode(message)
        throw err
      }
    }

    return { status: 'completed', outputs: collectedOutputs }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const status: ExecuteGraphResult['status'] = input.signal.aborted ? 'cancelled' : 'failed'
    log.warn({ runId: input.runId, err: message, status }, 'workflow graph ended with error')
    return { status, error: message }
  }
}

export interface WorkflowWorkerJob {
  runId: string
  userId: string
  sessionId: string
  prompt: WorkflowPrompt
  order: string[]
  network: 'allow' | 'deny'
  timeoutSec: number
  sandbox: {
    runDir: string
    mode: WorkflowSandboxMode
    cgroupPath?: string
    systemdSlice?: string
  }
}

export interface WorkflowWorkerResultFile {
  status: ExecuteGraphResult['status']
  outputs?: Record<string, unknown>
  error?: string
  workerPid: number
  cgroup?: string
}

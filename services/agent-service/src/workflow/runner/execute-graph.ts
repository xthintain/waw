import type { WorkflowPrompt, WorkflowRunStatus, WorkflowSandboxMode } from '@waw/shared-types'
import type { AgentRunner } from '../../agents/agent-runner'
import type { ConversationMemory } from '../../business/conversation-memory'
import type { ToolExecutor } from '../../business/tools/surface/tool-executor'
import type { ToolRegistry } from '../../business/tools/surface/tool-registry'
import { rootLogger } from '../../shared/logger'
import { resolveNodeInputs, collectUpstreamIds, type NodeOutputs } from '../graph/types'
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
  /** 全局并发上限：>0 时启用排队限流（就绪节点在额度内逐个放行）；0/缺省=同一层全并发（原语义） */
  maxConcurrent?: number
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
  buildSystemPrompt?: import('../nodes/exec-types').NodeExecContext['buildSystemPrompt']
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

    // 动态引擎：就绪池 + 并发上限调度。
    // limit>0 时，已就绪节点在额度内逐个放行（完成一个再看下一个）→ 排队/限流；
    // limit=0/缺省 时退化为「所有当前就绪节点全并发一次跑完」= 原静态分层语义。
    const limit = input.maxConcurrent && input.maxConcurrent > 0 ? input.maxConcurrent : 0
    const emitProgress = (snapshot: ProgressSnapshot): void => {
      nodes = snapshot.nodes
      input.onProgress?.(snapshot)
    }

    const pending = new Set<string>(input.order)
    const isReady = (nodeId: string): boolean => {
      const ups = collectUpstreamIds(input.prompt, nodeId)
      return ups.every((u) => outputs.has(u))
    }
    const runNode = async (nodeId: string): Promise<void> => {
      if (input.signal.aborted) {
        const message = 'run cancelled or timed out'
        emitProgress(markNodeFailed(nodes, nodeId, message))
        throw new Error(message)
      }
      const node = input.prompt[nodeId]!
      const exec = getNodeExecutor(node.class_type)
      emitProgress(markNodeRunning(nodes, nodeId))
      if (!exec) {
        const msg = `no executor for ${node.class_type}`
        emitProgress(markNodeFailed(nodes, nodeId, msg))
        throw new Error(msg)
      }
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
          buildSystemPrompt: input.buildSystemPrompt,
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
    }

    // 调度循环：pending 里不断有节点因上游完成而就绪，在并发额度内启动；额度用尽则等待任一 running 完成
    const running = new Set<Promise<void>>()
    while (pending.size > 0 || running.size > 0) {
      // 填充就绪节点到并发额度（limit=0 → 全部就绪一次放行）
      let advanced = false
      if (limit === 0 || running.size < limit) {
        for (const id of [...pending]) {
          if (limit > 0 && running.size >= limit) break
          if (!isReady(id)) continue
          pending.delete(id)
          const p = runNode(id).finally(() => running.delete(p) as unknown as void)
          running.add(p)
          advanced = true
        }
      }
      // 有在跑 → 等其中一个完成（释放额度让下一个就绪节点进入）
      if (running.size > 0) {
        await Promise.race(running)
      } else if (!advanced) {
        // 无 running 且本轮无任何就绪节点 → 存在无法推进的环/不可达节点
        const stuck = [...pending]
        if (stuck.length > 0) {
          throw new Error(`workflow stuck: nodes never become ready: ${stuck.join(', ')}`)
        }
        break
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
  maxConcurrent?: number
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

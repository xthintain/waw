/**
 * The graph execution core, ported from the web agent's `runner/execute-graph.ts`.
 *
 * WHAT "PER-RUN WORKER" MEANS HERE
 *
 * The web agent runs a graph in a child process so a runaway node cannot take the
 * server with it, and so CPU/memory limits apply per run. This program is a
 * single process by design (a terminal/desktop agent, one user), so the
 * equivalent guarantees are: each run gets its OWN AbortController and its own
 * executor path, runs concurrently with the conversation, and is bounded by
 * `timeoutSec` and `maxConcurrent`. What is NOT reproduced is process isolation —
 * a node that blocks the event loop blocks the program. That is a documented
 * trade of the single-process form, not an oversight.
 *
 * The scheduler is the web one verbatim: a ready pool where a node may start as
 * soon as every upstream node has outputs. `maxConcurrent` > 0 turns the pool into
 * a queue; 0 runs every ready node at once.
 */
import type { BundledNested, CallToolResult } from '../../plugin/bundled.js'
import type { NodeExecContext } from './kinds.js'
import { getNodeKind } from './kinds.js'
import {
  computeProgress,
  createInitialProgress,
  markNodeCompleted,
  markNodeFailed,
  markNodeRunning,
  withSubProgress,
  type ProgressSnapshot,
  type SubProgressRow,
} from './progress.js'
import {
  collectUpstreamIds,
  resolveNodeInputs,
  type NodeOutputs,
  type WorkflowPrompt,
} from './types.js'

export interface ExecuteGraphInput {
  runId: string
  /** The conversation the run is bound to, when it is bound to one. */
  sessionId?: string
  prompt: WorkflowPrompt
  /** Topological order from `validateWorkflowPrompt`. */
  order: readonly string[]
  /** Global cap; 0/absent = every ready node runs at once. */
  maxConcurrent?: number
  network: 'allow' | 'deny'
  signal: AbortSignal
  nested: BundledNested
  callTool: (
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<CallToolResult>
  onProgress?: (snapshot: ProgressSnapshot) => void
}

export interface ExecuteGraphResult {
  status: 'completed' | 'failed' | 'cancelled'
  /** Values collected from `Output` nodes, keyed by their `key` (or node id). */
  outputs?: Record<string, unknown>
  error?: string
}

export async function executeWorkflowGraph(input: ExecuteGraphInput): Promise<ExecuteGraphResult> {
  const outputs: NodeOutputs = new Map()
  const collected: Record<string, unknown> = {}
  const subProgressByNode = new Map<string, SubProgressRow[]>()
  let nodes = createInitialProgress(input.order, input.prompt)

  const allSubProgress = (): SubProgressRow[] => [...subProgressByNode.values()].flat()

  const emitProgress = (snapshot: ProgressSnapshot): void => {
    nodes = snapshot.nodes
    input.onProgress?.(withSubProgress(snapshot, allSubProgress()))
  }

  const reportSubProgress = (nodeId: string, rows: SubProgressRow[]): void => {
    subProgressByNode.set(nodeId, rows)
    const running = nodes.find((node) => node.status === 'running')
    input.onProgress?.(
      withSubProgress(
        {
          nodes,
          ...(running ? { currentNodeId: running.id } : {}),
          progress: computeProgress(nodes),
        },
        allSubProgress(),
      ),
    )
  }

  try {
    const limit = input.maxConcurrent && input.maxConcurrent > 0 ? input.maxConcurrent : 0
    const pending = new Set<string>(input.order)
    const isReady = (nodeId: string): boolean =>
      collectUpstreamIds(input.prompt, nodeId).every((u) => outputs.has(u))

    const runNode = async (nodeId: string): Promise<void> => {
      if (input.signal.aborted) {
        const message = 'run cancelled or timed out'
        emitProgress(markNodeFailed(nodes, nodeId, message))
        throw new Error(message)
      }
      const node = input.prompt[nodeId]!
      const kind = getNodeKind(node.class_type)
      emitProgress(markNodeRunning(nodes, nodeId))
      if (!kind) {
        const msg = `no executor for ${node.class_type}`
        emitProgress(markNodeFailed(nodes, nodeId, msg))
        throw new Error(msg)
      }
      const resolved = resolveNodeInputs((node.inputs ?? {}) as Record<string, unknown>, outputs)
      const ctx: NodeExecContext = {
        runId: input.runId,
        nodeId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        signal: input.signal,
        network: input.network,
        nested: input.nested,
        callTool: input.callTool,
        reportSubProgress: (rows) => reportSubProgress(nodeId, rows),
      }
      try {
        const outs = await kind.execute(resolved, ctx)
        outputs.set(nodeId, outs)
        if (node.class_type === 'Output') {
          const key =
            typeof resolved.key === 'string' && resolved.key.trim() ? resolved.key.trim() : nodeId
          collected[key] = outs[0] ?? null
        }
        emitProgress(markNodeCompleted(nodes, nodeId))
      } catch (err) {
        // The web engine lets the error bubble without touching progress, which
        // leaves a failed run looking like a node still running. Here the
        // snapshot is what the panel renders, so the failure is recorded where
        // it happened before it propagates.
        emitProgress(
          markNodeFailed(nodes, nodeId, err instanceof Error ? err.message : String(err)),
        )
        throw err
      }
    }

    const running = new Set<Promise<void>>()
    while (pending.size > 0 || running.size > 0) {
      let advanced = false
      if (limit === 0 || running.size < limit) {
        for (const id of [...pending]) {
          if (limit > 0 && running.size >= limit) break
          if (!isReady(id)) continue
          pending.delete(id)
          const p: Promise<void> = runNode(id).finally(() => {
            running.delete(p)
          })
          running.add(p)
          advanced = true
        }
      }
      if (running.size > 0) {
        await Promise.race(running)
      } else if (!advanced) {
        const stuck = [...pending]
        if (stuck.length > 0) {
          throw new Error(`workflow stuck: nodes never become ready: ${stuck.join(', ')}`)
        }
        break
      }
    }

    return { status: 'completed', outputs: collected }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // Keep what was already collected: a failing Assert comes AFTER the Output
    // nodes on purpose, so the report/result must still reach the task panel
    // and the caller instead of disappearing with the error.
    return {
      status: input.signal.aborted ? 'cancelled' : 'failed',
      error: message,
      outputs: collected,
    }
  }
}

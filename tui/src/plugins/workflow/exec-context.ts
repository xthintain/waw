import type { BundledNested, CallToolResult } from '../../plugin/bundled.js'
import type { SubProgressRow } from './progress.js'

/** What a workflow node is given while it runs. */
export interface NodeExecContext {
  runId: string
  /** The graph node currently executing. */
  nodeId: string
  /** The conversation the run is bound to (tool scoping), when there is one. */
  sessionId?: string
  /** Cancelled when the run is cancelled or times out. */
  signal: AbortSignal
  network: 'allow' | 'deny'
  /** One isolated child turn (Agent node). */
  nested: BundledNested
  /** One tool call through the kernel executor (Tool node). */
  callTool: (
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<CallToolResult>
  /** A node with internal work (AgentDag) reports its rows here. */
  reportSubProgress?: (rows: SubProgressRow[]) => void
}

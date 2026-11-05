// agent/parallel-bridge.ts — the host process's single parallel-session gate.
//
// The executor and the shell budget are built by the composition, long before
// the feed exists (the feed owns conversation state and is created after the
// kernel). The parallel coordinator is the opposite: it needs those conversations.
//
// Rather than threading a port back through six constructors, the feed installs
// one bridge here after it is built. Without a bridge every call is a no-op, so
// a unit test or a composition without parallel sessions keeps the old path.
import type { StreamBlock, ToolContext } from './types.js'

/** A write may proceed; `release` must run in a finally. */
export interface WriteGate {
  release: () => void
  /** Present means the call must NOT run: the file is claimed by another child. */
  error?: string
}

/** A held `toolchain` lease. A detached shell hands it to the task registry. */
export interface ToolchainLease {
  release: () => void
  holdUntilTask: (taskId: string) => void
}

export interface ParallelBridge {
  /**
   * Check claims and take the per-file write mutex. Only called for tools that
   * write files; a call that does not resolve a path is still allowed through.
   */
  beforeWrite(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<WriteGate>
  /**
   * Serialize build/test/install commands across every conversation. Returns
   * null when the command needs no lock.
   */
  acquireToolchain(
    sessionId: string | undefined,
    command: string,
    signal: AbortSignal,
  ): Promise<ToolchainLease | null>
  /** Live activity for the rail: a tool block with status run/done/err. */
  onToolBlock?(sessionId: string | undefined, block: Extract<StreamBlock, { kind: 'tool' }>): void
  /** A runtime notice for a child (usually: your claim was preempted). */
  notifyConflict?(sessionId: string, text: string): void
}

let current: ParallelBridge | null = null

export function setParallelBridge(bridge: ParallelBridge | null): void {
  current = bridge
}

export function getParallelBridge(): ParallelBridge | null {
  return current
}

/** Tools whose calls can write a workspace file and therefore need the gate. */
export function isWriteTool(name: string): boolean {
  return (
    name === 'fs::write_file' ||
    name === 'write' ||
    name === 'create_file' ||
    name === 'fs::create_file' ||
    name === 'cmd::apply_patch' ||
    name === 'fs::apply_patch' ||
    name === 'fs::remove' ||
    name === 'fs::move'
  )
}

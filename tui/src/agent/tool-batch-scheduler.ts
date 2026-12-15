/**
 * Read-only tool batching & bounded concurrency for a single model turn.
 *
 * Pure scheduling logic, kept separate from `runner.ts` so the runner only
 * orchestrates events/HITL while batch partitioning and concurrency limits are
 * unit-tested directly.
 */
import type { ToolDefinition } from './types.js'

/** Upper bound on concurrent read-only tool calls within one turn. */
export const MAX_CONCURRENT_READ_TOOLS = 8

/**
 * Built-in tools known to be side-effect-free (no workspace writes, no session
 * mutation, no human prompt). Any tool with `definition.readOnly === true` also
 * qualifies; anything else acts as a serial barrier.
 */
export const READ_ONLY_CONCURRENT_TOOLS: ReadonlySet<string> = new Set([
  // Workspace read-only
  'fs::read_file',
  'fs::list_dir',
  'fs::stat_path',
  'workspace::read_image',
  // Code, skill & discovery read-only (tool::load mutates surface, excluded)
  'code::map',
  'code::syntax',
  'skill::read',
  'plugin::help',
  'tool::search',
  // Memory & session read-only
  'mem::read_graph',
  'mem::search_nodes',
  'mem::open_nodes',
  'session::search_context',
  'session::read_compacted',
  // Host/plan/goal/design/workflow/plugin getters
  'cmd::plan::get',
  'cmd::goal::get',
  'cmd::design::get',
  'llm::list_models',
  'workflow::get_node_info',
  'workflow::get_run',
  'workflow::get_template',
  'workflow::list_nodes',
  'workflow::list_runs',
  'workflow::list_templates',
  'shell::list',
  'plugin::list',
  // Network & netdisk read-only
  'web::fetch',
  'web::search',
  'github::search',
  'github::inspect',
  'bdy::ls',
  'bdy::search',
  // Spec & pure misc
  'spec::index',
  'spec::read',
  'misc::echo',
  'misc::calc',
  'misc::now',
])

export function isConcurrentReadOnlyTool(
  name: string,
  definition?: Pick<ToolDefinition, 'name' | 'readOnly'>,
): boolean {
  if (definition?.readOnly === true) return true
  if (definition?.readOnly === false) return false
  return READ_ONLY_CONCURRENT_TOOLS.has(definition?.name ?? name)
}

export type ToolCallBatch<T> =
  | { readonly mode: 'parallel'; readonly calls: readonly T[] }
  | { readonly mode: 'serial'; readonly call: T }

/**
 * Split one turn's `tool_calls` into ordered execution batches:
 * - 2+ consecutive parallel-safe calls → one `parallel` batch
 * - single parallel-safe call or any barrier call → `serial` item
 */
export function partitionToolCalls<T>(
  calls: readonly T[],
  isParallelSafe: (call: T) => boolean,
): ToolCallBatch<T>[] {
  const batches: ToolCallBatch<T>[] = []
  let buf: T[] = []

  const flush = (): void => {
    if (buf.length >= 2) {
      batches.push({ mode: 'parallel', calls: buf })
    } else if (buf.length === 1) {
      batches.push({ mode: 'serial', call: buf[0]! })
    }
    buf = []
  }

  for (const call of calls) {
    if (isParallelSafe(call)) {
      buf.push(call)
    } else {
      flush()
      batches.push({ mode: 'serial', call })
    }
  }
  flush()
  return batches
}

/**
 * Run `worker` over `items` with at most `limit` in-flight promises, preserving
 * the input order in the returned array. Stops starting new items once `signal`
 * is aborted (unstarted slots remain `undefined` in the sparse tail, and callers
 * checking `signal.aborted` discard the partial batch).
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<R | undefined>> {
  const results: Array<R | undefined> = new Array(items.length)
  if (items.length === 0) return results
  const workers = Math.min(Math.max(1, Math.floor(limit)), items.length)
  let nextIndex = 0

  const runWorker = async (): Promise<void> => {
    for (;;) {
      if (signal.aborted) return
      const idx = nextIndex
      if (idx >= items.length) return
      nextIndex += 1
      results[idx] = await worker(items[idx]!, idx)
    }
  }

  await Promise.all(Array.from({ length: workers }, () => runWorker()))
  return results
}

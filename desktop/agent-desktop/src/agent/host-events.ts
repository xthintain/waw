/**
 * Host roster signals the shell reacts to but does not own.
 *
 * The TUI host pushes `plugins_updated` when the tool-server roster moves (a
 * plugin switched off in another window, an MCP server removed). The web agent
 * answers the same event by bumping a counter its hub panels subscribe to, so a
 * second window updates without a reload — this is that counter, kept in one
 * place instead of giving every panel its own listener.
 *
 * A version number rather than an event payload: consumers re-fetch what they
 * display, and the host remains the only authority for what is true.
 */
let pluginsVersion = 0
const listeners = new Set<() => void>()

export type TreeChangeSignal = {
  root: string
  nodeId?: string
  /** `git` comes from the host watcher, not from a tool call. */
  reason: 'snapshot' | 'checkout' | 'merge' | 'increment' | 'git'
}

let treeChange: TreeChangeSignal | null = null
let treeChangeVersion = 0
const treeListeners = new Set<() => void>()

/** A model-driven tree write landed: open workbenches refetch the list. */
export function notifyTreeChanged(signal: TreeChangeSignal): void {
  treeChange = signal
  treeChangeVersion += 1
  for (const listener of treeListeners) listener()
}

export function treeChangeState(): { version: number; signal: TreeChangeSignal | null } {
  return { version: treeChangeVersion, signal: treeChange }
}

export function subscribeTreeChanged(listener: () => void): () => void {
  treeListeners.add(listener)
  return () => {
    treeListeners.delete(listener)
  }
}

export function notifyPluginsUpdated(): void {
  pluginsVersion += 1
  for (const listener of listeners) listener()
}

export function getPluginsVersion(): number {
  return pluginsVersion
}

export function subscribePluginsUpdated(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Tests only: forget subscribers and rewind the counter. */
export function resetHostEvents(): void {
  pluginsVersion = 0
  listeners.clear()
  treeChange = null
  treeChangeVersion = 0
  treeListeners.clear()
}

/**
 * Whether the background-task panel is open, and which task it is looking at.
 *
 * Kept out of the app reducer on purpose: the panel is a view over host state
 * that no `Action` owns, and the tool card's chip has to open it from deep in
 * the transcript. A tiny store keeps both readers on one switch without
 * teaching the reducer about a modal it does not need to replay.
 */
export type TaskPanelScope = 'session' | 'all'

let opened = false
let selected: string | null = null
let scope: TaskPanelScope = 'session'
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function getTaskPanelVersion(): number {
  return version
}

export function subscribeTaskPanel(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function taskPanelOpen(): boolean {
  return opened
}

/** The task the panel shows, or null when it follows the newest row. */
export function taskPanelSelected(): string | null {
  return selected
}

export function taskPanelScope(): TaskPanelScope {
  return scope
}

/** Open the panel, optionally on one task (a tool card's chip does this). */
export function openTaskPanel(taskId?: string): void {
  if (taskId) selected = taskId
  scope = 'session'
  if (opened && !taskId) return
  opened = true
  emit()
}

export function closeTaskPanel(): void {
  if (!opened) return
  opened = false
  selected = null
  emit()
}

export function selectTask(taskId: string | null): void {
  if (selected === taskId) return
  selected = taskId
  emit()
}

export function setTaskPanelScope(next: TaskPanelScope): void {
  if (scope === next) return
  scope = next
  emit()
}

/** Tests only. */
export function resetTaskPanelStore(): void {
  opened = false
  selected = null
  scope = 'session'
  listeners.clear()
  version = 0
}

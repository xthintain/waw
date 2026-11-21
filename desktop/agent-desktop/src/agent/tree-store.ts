/**
 * The sidebar timeline: a project's snapshots, newest first.
 *
 * Every snapshot is a pair the HOST keeps together — the files at that moment
 * and the conversation they were captured with — so this store never merges or
 * rebuilds either half. It only mirrors the list, remembers which node the
 * working tree currently matches, and drives the two mutations (snapshot,
 * restore).
 *
 * State is per project, because the same host serves every project and a slow
 * list for one must not blank another.
 */
import { noteTimelineChanged } from './tree-vitals'
import { tuiTreeNodes, tuiTreeRestore, tuiTreeSnapshot } from './tui-host-api'
import type { TuiTimelineNode } from './tui-types'

export type TreeState = {
  /** False when `native/bdy-core` is missing; the timeline entry then hides. */
  available: boolean
  loaded: boolean
  loading: boolean
  /** A snapshot or restore is running for this project. */
  busy: boolean
  error: string | null
  nodes: TuiTimelineNode[]
  /** The node whose files the working tree currently matches. */
  checkoutId: string
}

export type TreeRow = {
  node: TuiTimelineNode
  /** 0 on the trunk, +1 for each branch level (a fork of a fork is 2). */
  depth: number
  isHead: boolean
}

export type TreeActionReply = {
  ok: boolean
  message?: string
  sessionId?: string
  commitId?: string
  forked?: boolean
  foreignConversation?: boolean
  emptyConversation?: boolean
}

const EMPTY: TreeState = {
  available: true,
  loaded: false,
  loading: false,
  busy: false,
  error: null,
  nodes: [],
  checkoutId: '',
}

/**
 * What the snapshot/restore dialog is about.
 *
 * The dialog kind lives in the store (`state.dialog`), which carries no
 * payload; the project and node it names live here. It is set immediately
 * before the dialog is opened and read once by the dialog body.
 */
export type TreeDialogTarget =
  | { kind: 'snapshot'; projectId: string; location: string }
  | { kind: 'restore'; projectId: string; location: string; node: TuiTimelineNode }

let dialogTarget: TreeDialogTarget | null = null

export function getTreeDialogTarget(): TreeDialogTarget | null {
  return dialogTarget
}

export function setTreeDialogTarget(next: TreeDialogTarget | null): void {
  dialogTarget = next
}

const byProject = new Map<string, TreeState>()
const openProjects = new Set<string>()
/** Bumped per project, so a slow reply cannot overwrite a newer one. */
const generations = new Map<string, number>()
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function getTreeVersion(): number {
  return version
}

export function subscribeTree(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function treeState(projectId: string): TreeState {
  return byProject.get(projectId) ?? EMPTY
}

export function isTreeOpen(projectId: string): boolean {
  return openProjects.has(projectId)
}

export function setTreeOpen(projectId: string, open: boolean): void {
  if (open === openProjects.has(projectId)) return
  if (open) openProjects.add(projectId)
  else openProjects.delete(projectId)
  emit()
}

function patch(projectId: string, next: Partial<TreeState>): void {
  byProject.set(projectId, { ...treeState(projectId), ...next })
  emit()
}

function nextGeneration(projectId: string): number {
  const value = (generations.get(projectId) ?? 0) + 1
  generations.set(projectId, value)
  return value
}

/**
 * Order the nodes for the sidebar: newest first, with branch rows indented
 * under the point they forked from.
 *
 * Depth comes from the parent chain rather than the branch name: a branch name
 * is free-form, while "my parent is on another branch" is exactly what a fork
 * is. It is capped so a long history of forks cannot push rows off the rail.
 */
export function treeRows(nodes: TuiTimelineNode[], checkoutId: string, maxDepth = 3): TreeRow[] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const depths = new Map<string, number>()
  const depthOf = (node: TuiTimelineNode, seen: Set<string>): number => {
    const known = depths.get(node.id)
    if (known !== undefined) return known
    if (!node.parentId || seen.has(node.id)) return 0
    const parent = byId.get(node.parentId)
    if (!parent) return 0
    seen.add(node.id)
    const parentDepth = depthOf(parent, seen)
    const depth = parent.branch === node.branch ? parentDepth : parentDepth + 1
    const capped = Math.min(depth, maxDepth)
    depths.set(node.id, capped)
    return capped
  }
  return [...nodes]
    .sort((a, b) => b.timeMs - a.timeMs)
    .map((node) => ({
      node,
      depth: depthOf(node, new Set()),
      isHead: node.id === checkoutId,
    }))
}

/**
 * Load (or refresh) a project's timeline. An empty location is "no timeline".
 *
 * A read is skipped while a mutation owns the project (`busy`): a list
 * requested before the snapshot would otherwise land after it and put the
 * pre-snapshot nodes back on the rail. `force` is for callers that just
 * changed something on the host and must see it.
 */
export async function loadTree(
  projectId: string,
  location: string,
  options: { force?: boolean } = {},
): Promise<void> {
  if (treeState(projectId).busy && !options.force) return
  if (!location.trim()) {
    byProject.set(projectId, { ...EMPTY, loaded: true, available: false })
    emit()
    return
  }
  const generation = nextGeneration(projectId)
  patch(projectId, { loading: true })
  const reply = await tuiTreeNodes(location)
  if (generations.get(projectId) !== generation) return
  if (!reply.ok) {
    patch(projectId, {
      loading: false,
      loaded: true,
      available: reply.available !== false,
      error: reply.message ?? '时间线读取失败',
    })
    return
  }
  patch(projectId, {
    loading: false,
    loaded: true,
    available: reply.available !== false,
    error: null,
    nodes: reply.nodes ?? [],
    checkoutId: reply.checkoutId ?? '',
  })
}

/** Apply the list a mutation returned, so the sidebar updates without a refetch. */
function applyList(
  projectId: string,
  reply: { nodes?: TuiTimelineNode[]; checkoutId?: string; root?: string },
): void {
  if (!reply.nodes) return
  patch(projectId, {
    nodes: reply.nodes,
    checkoutId: reply.checkoutId ?? '',
    loaded: true,
    error: null,
  })
}

/**
 * Store `message` + the session's conversation as a node.
 *
 * No parent is sent: the host snapshots onto the in-place HEAD, which is the
 * node whose files are checked out. Picking the node the sidebar highlights
 * would fork whenever that highlight is stale.
 */
export async function snapshotTree(
  projectId: string,
  location: string,
  sessionId: string,
  message: string,
  /** Snapshot from this node; the host forks when it is not HEAD's ancestor. */
  parentId?: string,
): Promise<TreeActionReply> {
  if (treeState(projectId).busy) return { ok: false, message: '已有操作在进行' }
  patch(projectId, { busy: true, error: null })
  try {
    const reply = await tuiTreeSnapshot({
      location,
      sessionId,
      message,
      ...(parentId ? { parentId } : {}),
    })
    if (!reply.ok) {
      patch(projectId, { busy: false, error: reply.message ?? '快照失败' })
      return { ok: false, message: reply.message }
    }
    applyList(projectId, reply)
    // A new node enters the upload queue on the host: let the vitals rail see
    // it without waiting for its 12s tick.
    noteTimelineChanged(projectId, location)
    return { ok: true, sessionId: reply.sessionId, commitId: reply.commitId, forked: reply.forked }
  } finally {
    patch(projectId, { busy: false })
  }
}

// ---- node-tree workspace ---------------------------------------------------
//
// The node tree is a full-screen overlay OR a right-hand panel, one component
// in two layouts. Which project it shows and which layout it uses live here
// rather than in a component, because three things open it: the sidebar button,
// the focus-mode dock and the branch consumer — and the branch consumer must be
// able to close it while the component is mounted.

export type NodeTreeLayout = 'panel' | 'full'

export type NodeTreeUi = {
  projectId: string | null
  layout: NodeTreeLayout
}

const NODE_TREE_LAYOUT_KEY = 'waw.nodeTree.layout'

function readStoredLayout(): NodeTreeLayout {
  try {
    if (typeof localStorage === 'undefined') return 'panel'
    return localStorage.getItem(NODE_TREE_LAYOUT_KEY) === 'full' ? 'full' : 'panel'
  } catch {
    return 'panel'
  }
}

let nodeTreeProjectId: string | null = null
let nodeTreeLayout: NodeTreeLayout = readStoredLayout()

/** Open the node tree for a project, optionally switching layout in the act. */
export function openNodeTree(projectId: string, layout?: NodeTreeLayout): void {
  const changed =
    nodeTreeProjectId !== projectId || (layout !== undefined && layout !== nodeTreeLayout)
  nodeTreeProjectId = projectId
  if (layout !== undefined) setNodeTreeLayout(layout)
  if (changed) emit()
}

export function closeNodeTree(): void {
  if (nodeTreeProjectId === null) return
  nodeTreeProjectId = null
  emit()
}

export function setNodeTreeLayout(layout: NodeTreeLayout): void {
  if (nodeTreeLayout === layout) return
  nodeTreeLayout = layout
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(NODE_TREE_LAYOUT_KEY, layout)
  } catch {
    // Storage unavailable: the layout still holds for this session.
  }
  emit()
}

export function nodeTreeUi(): NodeTreeUi {
  return { projectId: nodeTreeProjectId, layout: nodeTreeLayout }
}

/**
 * Put the node's files and conversation back.
 *
 * The host returns the conversation id that now owns the node; the caller opens
 * it (the transcript on screen may be the pre-restore copy of the same chat).
 */
export async function restoreTree(
  projectId: string,
  location: string,
  commitId: string,
): Promise<TreeActionReply> {
  if (treeState(projectId).busy) return { ok: false, message: '已有操作在进行' }
  patch(projectId, { busy: true, error: null })
  try {
    const reply = await tuiTreeRestore({ location, commitId, projectId })
    if (!reply.ok) {
      patch(projectId, { busy: false, error: reply.message ?? '回溯失败' })
      return { ok: false, message: reply.message }
    }
    applyList(projectId, reply)
    // A restore writes files back, which the host queues like any other write.
    noteTimelineChanged(projectId, location)
    return {
      ok: true,
      sessionId: reply.sessionId,
      commitId: reply.commitId,
      foreignConversation: reply.foreignConversation,
      emptyConversation: reply.emptyConversation,
    }
  } finally {
    patch(projectId, { busy: false })
  }
}

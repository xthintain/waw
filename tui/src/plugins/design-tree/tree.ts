/**
 * 执行树的纯规则。
 *
 * 一次设计——新项目，或对现有项目的整体性修改/更新——被表达成一棵树：
 * 项目 → 模块 → 功能 → 能力组件/功能描述。每个节点必须带 `tag`，它就是该
 * 节点的详细计划。规则只在这里写一遍：模型工具（`cmd::design::*`）、桌面
 * 宿主路由（`/design-tree/reject`）与验证都走同一套不变量。
 *
 * 确认权在模型：`completeNode` 把节点推进到 `awaiting_confirmation`，模型自检
 * 后用 `confirmNodes` 写成 `done`；用户仍可在面板打回（`rejectNode`）。同一棵
 * 树上同时至多一个 `in_progress`。
 *
 * `revision` 只随节点内容/状态变化 +1。验证结论的写入不动 revision——否则
 * 「验证通过」本身就会让刚写下的 `verification.revision` 过期。
 */
import type {
  DesignIssue,
  DesignNode,
  DesignNodeKind,
  DesignNodeStatus,
  DesignTree,
} from '@waw/shared-types'
import { resetDependentNodes, type CascadedNode } from './cascade.js'
import { isExecutableLeaf } from './leaf.js'
import { tagAtomicityIssue, tagShapeIssue } from './tag-rules.js'

export { isExecutableLeaf } from './leaf.js'
export type { CascadedNode } from './cascade.js'

export {
  TAG_ATOMIC_ACCEPTANCE_MAX,
  TAG_ATOMIC_ARCH_PATHS_MAX,
  TAG_ATOMIC_OVERVIEW_MAX,
  tagAtomicityIssue,
  tagShapeIssue,
} from './tag-rules.js'

export const DESIGN_KINDS: readonly DesignNodeKind[] = [
  'module',
  'feature',
  'capability',
  'description',
]

export const DESIGN_STATUSES: readonly DesignNodeStatus[] = [
  'pending',
  'in_progress',
  'awaiting_confirmation',
  'done',
  'blocked',
  'skipped',
]

export type DesignMutation =
  | {
      ok: true
      tree: DesignTree
      deleted?: number
      confirmed?: number
      cascaded?: CascadedNode[]
    }
  | { ok: false; error: string }

export interface OpenDesignInput {
  id: string
  sessionId: string
  title: string
  objective?: string
  at: string
}

export interface AddDesignNodeInput {
  id: string
  parentId: string | null
  kind: DesignNodeKind
  title: string
  tag: string
  /** Nodes that must finish before this one; ids inside the same tree. */
  dependsOn?: string[]
  at: string
}

export interface UpdateDesignNodeInput {
  nodeId: string
  title?: string
  tag?: string
  kind?: DesignNodeKind
  dependsOn?: string[]
  at: string
}

export function createDesignTree(input: OpenDesignInput): DesignMutation {
  const title = input.title.trim()
  if (!title) return { ok: false, error: '执行树标题不能为空' }
  const tree: DesignTree = {
    id: input.id,
    sessionId: input.sessionId,
    title,
    ...(input.objective?.trim() ? { objective: input.objective.trim() } : {}),
    status: 'active',
    nodes: [],
    revision: 0,
    createdAt: input.at,
    updatedAt: input.at,
  }
  return { ok: true, tree }
}

export function nodeById(tree: DesignTree, nodeId: string): DesignNode | undefined {
  return tree.nodes.find((node) => node.id === nodeId)
}

/** Siblings in display order. */
export function childrenOf(tree: DesignTree, parentId: string | null): DesignNode[] {
  return tree.nodes.filter((node) => node.parentId === parentId).sort((a, b) => a.order - b.order)
}

/** The node and everything beneath it, depth-first in display order. */
export function subtreeOf(tree: DesignTree, nodeId: string): DesignNode[] {
  const out: DesignNode[] = []
  const visit = (id: string) => {
    const node = nodeById(tree, id)
    if (!node) return
    out.push(node)
    for (const child of childrenOf(tree, id)) visit(child.id)
  }
  visit(nodeId)
  return out
}

/**
 * Content fingerprint of one feature subtree (the feature itself + descendants).
 *
 * Incremental verification compares this against the record the last verify
 * left behind: an unchanged subtree keeps its verdict, a changed one is checked
 * again. Fields that do not change what the verifier reads (order, note,
 * timestamps, confirmation time) are deliberately excluded — re-ordering
 * siblings must not buy a model call.
 */
export function featureFingerprint(tree: DesignTree, featureId: string): string {
  const rows = subtreeOf(tree, featureId)
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((node) =>
      [
        node.id,
        node.kind,
        node.status,
        node.title,
        (node.dependsOn ?? []).slice().sort().join(','),
        node.tag,
      ].join('\u0001'),
    )
    .join('\u0002')
  // FNV-1a. Collisions would only skip a re-check, so the length rides along.
  let hash = 0x811c9dc5
  for (let i = 0; i < rows.length; i += 1) {
    hash ^= rows.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${(hash >>> 0).toString(16)}:${rows.length}`
}

/** Root → node, inclusive. Empty when the id is unknown. */
export function pathOf(tree: DesignTree, nodeId: string | null | undefined): DesignNode[] {
  if (!nodeId) return []
  const path: DesignNode[] = []
  let current = nodeById(tree, nodeId)
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    path.unshift(current)
    current = current.parentId ? nodeById(tree, current.parentId) : undefined
  }
  return path
}

export function depthOf(tree: DesignTree, nodeId: string): number {
  return Math.max(0, pathOf(tree, nodeId).length - 1)
}

/** Trimmed, de-duplicated dependency ids in authored order. */
export function normalizeDependsOn(ids: readonly string[] | undefined): string[] {
  const out: string[] = []
  for (const raw of ids ?? []) {
    const id = raw.trim()
    if (!id || out.includes(id)) continue
    out.push(id)
  }
  return out
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

/**
 * A cycle in the dependency graph, as the path that closes it.
 *
 * `override` lets `addNode` check the graph the new node is about to join,
 * before it exists in `tree.nodes`.
 */
function findDependencyCycle(
  nodes: DesignNode[],
  override?: { nodeId: string; dependsOn: string[] },
): string[] | null {
  const deps = new Map<string, string[]>()
  for (const node of nodes) deps.set(node.id, node.dependsOn ?? [])
  if (override) deps.set(override.nodeId, override.dependsOn)
  const state = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []
  const visit = (id: string): string[] | null => {
    const seen = state.get(id)
    if (seen === 'done') return null
    if (seen === 'visiting') {
      const start = stack.indexOf(id)
      return [...stack.slice(start >= 0 ? start : 0), id]
    }
    state.set(id, 'visiting')
    stack.push(id)
    for (const dep of deps.get(id) ?? []) {
      if (!deps.has(dep)) continue
      const found = visit(dep)
      if (found) return found
    }
    stack.pop()
    state.set(id, 'done')
    return null
  }
  for (const id of deps.keys()) {
    const found = visit(id)
    if (found) return found
  }
  return null
}

function dependsOnError(
  nodes: DesignNode[],
  nodeId: string,
  dependsOn: readonly string[],
): string | null {
  for (const dep of dependsOn) {
    if (dep === nodeId) return '节点不能依赖自己'
    if (!nodes.some((node) => node.id === dep)) return `依赖的节点不存在：${dep}`
  }
  const cycle = findDependencyCycle(nodes, { nodeId, dependsOn: [...dependsOn] })
  return cycle ? `依赖成环：${cycle.join(' → ')}` : null
}

/** module → feature → capability/description; sub-modules are allowed. */
export function canNest(parentKind: DesignNodeKind | null, childKind: DesignNodeKind): boolean {
  if (parentKind === null) return childKind === 'module'
  if (parentKind === 'module') return childKind === 'module' || childKind === 'feature'
  if (parentKind === 'feature') return childKind === 'capability' || childKind === 'description'
  return childKind === 'capability' || childKind === 'description'
}

function bump(tree: DesignTree, nodes: DesignNode[], at: string): DesignTree {
  return {
    ...tree,
    nodes,
    revision: tree.revision + 1,
    updatedAt: at,
  }
}

function requireActive(tree: DesignTree): string | null {
  return tree.status === 'active'
    ? null
    : '执行树已结束（status 不是 active），先 cmd::design::close status="active" 重开'
}

function validateText(title: string, tag: string): string | null {
  if (!title) return '节点标题不能为空'
  if (!tag) return '节点必须带 tag（该节点的详细计划：目标 / 边界 / 验收 / 依赖），不能留空'
  return null
}

export function addNode(tree: DesignTree, input: AddDesignNodeInput): DesignMutation {
  const inactive = requireActive(tree)
  if (inactive) return { ok: false, error: inactive }
  const title = input.title.trim()
  const tag = input.tag.trim()
  const invalid = validateText(title, tag)
  if (invalid) return { ok: false, error: invalid }
  if (!DESIGN_KINDS.includes(input.kind)) return { ok: false, error: `未知节点类型 ${input.kind}` }
  if (nodeById(tree, input.id)) return { ok: false, error: `节点 id 重复：${input.id}` }

  let parentKind: DesignNodeKind | null = null
  if (input.parentId !== null) {
    const parent = nodeById(tree, input.parentId)
    if (!parent) return { ok: false, error: `父节点不存在：${input.parentId}` }
    parentKind = parent.kind
  }
  if (!canNest(parentKind, input.kind)) {
    return {
      ok: false,
      error:
        parentKind === null
          ? '根节点必须是 module；feature 及以下要挂在模块/功能下面'
          : `${parentKind} 下不能直接放 ${input.kind}（module → feature → capability/description）`,
    }
  }

  const dependsOn = normalizeDependsOn(input.dependsOn)
  const dependencyError = dependsOnError(tree.nodes, input.id, dependsOn)
  if (dependencyError) return { ok: false, error: dependencyError }

  const siblings = childrenOf(tree, input.parentId)
  const order = siblings.reduce((max, node) => Math.max(max, node.order), -1) + 1
  const node: DesignNode = {
    id: input.id,
    parentId: input.parentId,
    kind: input.kind,
    title,
    tag,
    status: 'pending',
    ...(dependsOn.length > 0 ? { dependsOn } : {}),
    order,
    createdAt: input.at,
    updatedAt: input.at,
  }
  return { ok: true, tree: bump(tree, [...tree.nodes, node], input.at) }
}

export function updateNode(tree: DesignTree, input: UpdateDesignNodeInput): DesignMutation {
  const inactive = requireActive(tree)
  if (inactive) return { ok: false, error: inactive }
  const node = nodeById(tree, input.nodeId)
  if (!node) return { ok: false, error: `节点不存在：${input.nodeId}` }

  const title = input.title === undefined ? node.title : input.title.trim()
  const tag = input.tag === undefined ? node.tag : input.tag.trim()
  const invalid = validateText(title, tag)
  if (invalid) return { ok: false, error: invalid }
  const kind = input.kind ?? node.kind
  if (!DESIGN_KINDS.includes(kind)) return { ok: false, error: `未知节点类型 ${kind}` }

  if (kind !== node.kind) {
    const parent = node.parentId ? nodeById(tree, node.parentId) : undefined
    if (!canNest(parent?.kind ?? null, kind)) {
      return { ok: false, error: `${parent?.kind ?? '根'} 下不能直接放 ${kind}` }
    }
    for (const child of childrenOf(tree, node.id)) {
      if (!canNest(kind, child.kind)) {
        return { ok: false, error: `${kind} 下不能直接放子节点 ${child.kind}（${child.title}）` }
      }
    }
  }

  const dependsOn =
    input.dependsOn === undefined ? (node.dependsOn ?? []) : normalizeDependsOn(input.dependsOn)
  const dependencyError = dependsOnError(tree.nodes, node.id, dependsOn)
  if (dependencyError) return { ok: false, error: dependencyError }

  // Changing the plan of a node that was already confirmed (or is waiting for
  // confirmation) invalidates that confirmation: it was given against the old
  // plan. Send it back to pending so the tree cannot claim work that no longer
  // matches what the user agreed to. This is the mechanism for "user changed
  // their mind / the project changed": edit the node, it re-enters the queue.
  const dependenciesChanged = !sameIds(dependsOn, node.dependsOn ?? [])
  const planChanged =
    title !== node.title || tag !== node.tag || kind !== node.kind || dependenciesChanged
  const needsRedo =
    planChanged && (node.status === 'done' || node.status === 'awaiting_confirmation')
  const nodes = tree.nodes.map((row) => {
    if (row.id !== node.id) return row
    const next: DesignNode = {
      ...row,
      title,
      tag,
      kind,
      updatedAt: input.at,
      ...(needsRedo
        ? {
            status: 'pending' as const,
            note: `计划已更新（${input.at}），需按新 tag 重新实现并确认`,
          }
        : {}),
    }
    // Dependencies are optional in the wire shape; an emptied list is removed
    // rather than stored as `[]` so old trees stay byte-identical.
    if (dependsOn.length > 0) next.dependsOn = dependsOn
    else delete next.dependsOn
    return next
  })
  // `confirmedAt` is deleted (not set to undefined) so the JSON stays clean.
  for (const row of nodes) {
    if (row.id === node.id && needsRedo) delete row.confirmedAt
  }
  const cascade = needsRedo
    ? resetDependentNodes(nodes, node.id, title, input.at)
    : { nodes, cascaded: [] }
  const next = bump(tree, cascade.nodes, input.at)
  if (needsRedo && next.currentNodeId === node.id) delete next.currentNodeId
  return {
    ok: true,
    tree: next,
    ...(cascade.cascaded.length > 0 ? { cascaded: cascade.cascaded } : {}),
  }
}

export function moveNode(
  tree: DesignTree,
  input: { nodeId: string; parentId: string | null; at: string },
): DesignMutation {
  const inactive = requireActive(tree)
  if (inactive) return { ok: false, error: inactive }
  const node = nodeById(tree, input.nodeId)
  if (!node) return { ok: false, error: `节点不存在：${input.nodeId}` }
  if (input.parentId === node.id) return { ok: false, error: '不能把节点移到它自己下面' }
  if (input.parentId !== null) {
    const parent = nodeById(tree, input.parentId)
    if (!parent) return { ok: false, error: `父节点不存在：${input.parentId}` }
    if (subtreeOf(tree, node.id).some((row) => row.id === parent.id)) {
      return { ok: false, error: '不能把节点移到它自己的后代下面' }
    }
    if (!canNest(parent.kind, node.kind)) {
      return { ok: false, error: `${parent.kind} 下不能直接放 ${node.kind}` }
    }
  } else if (node.kind !== 'module') {
    return { ok: false, error: '根节点必须是 module' }
  }
  if (node.parentId === input.parentId) return { ok: true, tree }

  const siblings = childrenOf(tree, input.parentId).filter((row) => row.id !== node.id)
  const order = siblings.reduce((max, row) => Math.max(max, row.order), -1) + 1
  const nodes = tree.nodes.map((row) =>
    row.id === node.id ? { ...row, parentId: input.parentId, order, updatedAt: input.at } : row,
  )
  return { ok: true, tree: bump(tree, nodes, input.at) }
}

/** Delete the node and its whole subtree. */
export function deleteNode(
  tree: DesignTree,
  input: { nodeId: string; at: string },
): DesignMutation {
  const inactive = requireActive(tree)
  if (inactive) return { ok: false, error: inactive }
  if (!nodeById(tree, input.nodeId)) return { ok: false, error: `节点不存在：${input.nodeId}` }
  const doomed = new Set(subtreeOf(tree, input.nodeId).map((node) => node.id))
  // Deleting a node another branch waits on would silently rewrite that plan.
  // Refuse instead and name the dependents, so the model can edit their
  // `depends_on` first (dependencies typed into the tree are a contract).
  const external = tree.nodes.filter(
    (row) => !doomed.has(row.id) && (row.dependsOn ?? []).some((dep) => doomed.has(dep)),
  )
  if (external.length > 0) {
    return {
      ok: false,
      error: `这些节点依赖要删除的子树：${external
        .map((row) => `「${row.title}」(${row.id})`)
        .join('、')}；先更新它们的 depends_on 再删除`,
    }
  }
  const nodes = tree.nodes.filter((node) => !doomed.has(node.id))
  const next = bump(tree, nodes, input.at)
  if (next.currentNodeId && doomed.has(next.currentNodeId)) delete next.currentNodeId
  return { ok: true, tree: next, deleted: doomed.size }
}

export function inProgressNode(tree: DesignTree): DesignNode | undefined {
  return tree.nodes.find((node) => node.status === 'in_progress')
}

export function awaitingNodes(tree: DesignTree): DesignNode[] {
  return tree.nodes.filter((node) => node.status === 'awaiting_confirmation')
}

export function startNode(tree: DesignTree, input: { nodeId: string; at: string }): DesignMutation {
  const inactive = requireActive(tree)
  if (inactive) return { ok: false, error: inactive }
  const node = nodeById(tree, input.nodeId)
  if (!node) return { ok: false, error: `节点不存在：${input.nodeId}` }
  if (node.status === 'done' || node.status === 'skipped') {
    return { ok: false, error: `节点已是 ${node.status}，不能重新开始` }
  }
  if (node.status === 'awaiting_confirmation') {
    return {
      ok: false,
      error:
        '该节点已实现、等确认；用 cmd::design::confirm_node 确认，或让用户在副栏打回后继续修改',
    }
  }
  const current = inProgressNode(tree)
  if (current && current.id !== node.id) {
    return {
      ok: false,
      error: `已有进行中的节点 ${current.id}（${current.title}）；一次只推进一个分支，先 complete_node`,
    }
  }
  const awaiting = awaitingNodes(tree)
  if (awaiting.length > 0 && !awaiting.some((row) => row.id === node.id)) {
    return {
      ok: false,
      error: `还有 ${awaiting.length} 个节点等确认（${awaiting
        .slice(0, 3)
        .map((row) => row.title)
        .join('、')}）；先 confirm_node 确认，或等用户打回后再开下一个分支`,
    }
  }
  const nodes = tree.nodes.map((row) =>
    row.id === node.id ? { ...row, status: 'in_progress' as const, updatedAt: input.at } : row,
  )
  return { ok: true, tree: { ...bump(tree, nodes, input.at), currentNodeId: node.id } }
}

/** The model parks a finished node here, then confirms it after its own check. */
export function completeNode(
  tree: DesignTree,
  input: { nodeId: string; note?: string; at: string },
): DesignMutation {
  const inactive = requireActive(tree)
  if (inactive) return { ok: false, error: inactive }
  const node = nodeById(tree, input.nodeId)
  if (!node) return { ok: false, error: `节点不存在：${input.nodeId}` }
  if (node.status !== 'in_progress') {
    return { ok: false, error: `只有 in_progress 节点能标记完成（当前 ${node.status}）` }
  }
  const note = input.note?.trim()
  const nodes = tree.nodes.map((row) =>
    row.id === node.id
      ? {
          ...row,
          status: 'awaiting_confirmation' as const,
          updatedAt: input.at,
          ...(note ? { note } : {}),
        }
      : row,
  )
  return { ok: true, tree: { ...bump(tree, nodes, input.at), currentNodeId: node.id } }
}

/**
 * Confirm the nodes the model finished (`awaiting_confirmation` → `done`).
 *
 * Every id is checked before anything is written, so a bad batch changes
 * nothing. Already-done ids are accepted as no-ops: a parallel run's result can
 * be confirmed again without having to filter out what another call already
 * confirmed. The revision bumps once per batch, not once per node.
 */
export function confirmNodes(
  tree: DesignTree,
  input: { nodeIds: string[]; at: string },
): DesignMutation {
  const ids = [...new Set(input.nodeIds.map((id) => id.trim()).filter(Boolean))]
  if (ids.length === 0) return { ok: false, error: 'nodeIds 不能为空' }
  const nodesById = new Map(tree.nodes.map((node) => [node.id, node]))
  const missing = ids.filter((id) => !nodesById.has(id))
  if (missing.length > 0) return { ok: false, error: `节点不存在：${missing.join('、')}` }
  const invalid = ids
    .map((id) => nodesById.get(id))
    .filter(
      (node): node is DesignNode =>
        node !== undefined && node.status !== 'awaiting_confirmation' && node.status !== 'done',
    )
  if (invalid.length > 0) {
    return {
      ok: false,
      error: `只有待确认节点能确认（${invalid
        .map((node) => `${node.id} 当前 ${node.status}`)
        .join('、')}）`,
    }
  }
  const pending = new Set(ids.filter((id) => nodesById.get(id)?.status === 'awaiting_confirmation'))
  if (pending.size === 0) return { ok: true, tree, confirmed: 0 }
  const nodes = tree.nodes.map((row) =>
    pending.has(row.id)
      ? { ...row, status: 'done' as const, confirmedAt: input.at, updatedAt: input.at }
      : row,
  )
  return { ok: true, tree: bump(tree, nodes, input.at), confirmed: pending.size }
}

/** User-only: send the node back to the model with an optional reason. */
export function rejectNode(
  tree: DesignTree,
  input: { nodeId: string; note?: string; at: string },
): DesignMutation {
  const inactive = requireActive(tree)
  if (inactive) return { ok: false, error: inactive }
  const node = nodeById(tree, input.nodeId)
  if (!node) return { ok: false, error: `节点不存在：${input.nodeId}` }
  if (node.status !== 'awaiting_confirmation') {
    return { ok: false, error: `只有待确认节点能打回（当前 ${node.status}）` }
  }
  const reason = input.note?.trim()
  const rejected = tree.nodes.map((row) =>
    row.id === node.id
      ? {
          ...row,
          status: 'in_progress' as const,
          note: reason ? `打回：${reason}` : '用户打回，需要继续修改',
          updatedAt: input.at,
        }
      : row,
  )
  const cascade = resetDependentNodes(rejected, node.id, node.title, input.at)
  return {
    ok: true,
    tree: { ...bump(tree, cascade.nodes, input.at), currentNodeId: node.id },
    ...(cascade.cascaded.length > 0 ? { cascaded: cascade.cascaded } : {}),
  }
}

/**
 * The one node the model should work on next: depth-first, skipping skipped and
 * blocked subtrees. A node with pending children is not actionable itself — the
 * branch is worked leaf-first. While a branch is open (in_progress or awaiting
 * confirmation), nothing else is offered: branches finish one at a time.
 */
export function nextNode(tree: DesignTree): DesignNode | null {
  if (inProgressNode(tree) || awaitingNodes(tree).length > 0) return null
  const visit = (nodes: DesignNode[]): DesignNode | null => {
    for (const node of nodes) {
      if (node.status === 'done' || node.status === 'skipped' || node.status === 'blocked') continue
      if (node.status === 'in_progress' || node.status === 'awaiting_confirmation') return null
      const children = childrenOf(tree, node.id)
      if (children.length > 0) {
        const found = visit(children)
        if (found) return found
        // Every child is closed: the parent itself still needs closing.
        if (node.status === 'pending') return node
        continue
      }
      if (node.status === 'pending') return node
    }
    return null
  }
  return visit(childrenOf(tree, null))
}

/** Cheap, deterministic checks — run before spending any model calls. */
export function structuralIssues(tree: DesignTree): DesignIssue[] {
  const issues: DesignIssue[] = []
  const ids = new Set(tree.nodes.map((node) => node.id))
  for (const node of tree.nodes) {
    for (const dep of node.dependsOn ?? []) {
      if (dep === node.id) {
        issues.push({
          nodeId: node.id,
          code: 'missing_dependency',
          message: `「${node.title}」依赖自己`,
        })
      } else if (!ids.has(dep)) {
        issues.push({
          nodeId: node.id,
          code: 'missing_dependency',
          message: `「${node.title}」依赖的节点已不存在：${dep}`,
        })
      }
    }
  }
  const cycle = findDependencyCycle(tree.nodes)
  if (cycle) {
    const first = cycle[0]
    issues.push({
      nodeId: first,
      code: 'dependency_cycle',
      message: `依赖成环：${cycle.map((id) => nodeById(tree, id)?.title ?? id).join(' → ')}`,
    })
  }
  for (const node of tree.nodes) {
    if (!node.tag.trim()) {
      issues.push({
        nodeId: node.id,
        code: 'empty_tag',
        message: `「${node.title}」没有 tag（详细计划）`,
      })
    } else {
      const shape = tagShapeIssue(node)
      if (shape) {
        issues.push(shape)
      } else {
        const atomic = tagAtomicityIssue(node, isExecutableLeaf(tree, node))
        if (atomic) issues.push(atomic)
      }
    }
    if (node.status === 'blocked') {
      issues.push({
        nodeId: node.id,
        code: 'unfinished',
        message: `「${node.title}」仍受阻${node.note ? `：${node.note}` : ''}`,
      })
    } else if (node.status !== 'done' && node.status !== 'skipped') {
      issues.push({
        nodeId: node.id,
        code: 'unfinished',
        message: `「${node.title}」尚未完成并确认（${node.status}）`,
      })
    }
    if (node.kind === 'feature') {
      const descendants = subtreeOf(tree, node.id).filter((row) => row.id !== node.id)
      if (!descendants.some((row) => row.kind === 'capability' || row.kind === 'description')) {
        issues.push({
          nodeId: node.id,
          code: 'missing_children',
          message: `功能「${node.title}」下面没有 capability/description 节点`,
        })
      }
    }
  }
  // Duplicate titles are only confusing among siblings; the same name under two
  // modules is a legitimate coincidence.
  const byParent = new Map<string, DesignNode[]>()
  for (const node of tree.nodes) {
    const key = node.parentId ?? ''
    const list = byParent.get(key) ?? []
    list.push(node)
    byParent.set(key, list)
  }
  for (const siblings of byParent.values()) {
    const seen = new Map<string, DesignNode>()
    for (const node of siblings) {
      const key = node.title.trim().toLowerCase()
      const first = seen.get(key)
      if (first) {
        issues.push({
          nodeId: node.id,
          code: 'duplicate_title',
          message: `同级标题重复：「${node.title}」（与 ${first.id} 同名）`,
        })
      } else {
        seen.set(key, node)
      }
    }
  }
  return issues
}

/**
 * Why `close status="done"` must be refused, or null.
 *
 * A passing verification only counts for the exact tree it checked: any content
 * or status change bumps `revision` and the result is stale.
 */
export function closeGate(tree: DesignTree): string | null {
  if (tree.nodes.length === 0) return '执行树还没有节点'
  const unfinished = tree.nodes.filter(
    (node) => node.status !== 'done' && node.status !== 'skipped',
  )
  if (unfinished.length > 0) {
    return `还有 ${unfinished.length} 个节点未确认完成（如「${unfinished[0]?.title ?? ''}」）；逐个完成并 confirm_node 确认`
  }
  const verification = tree.verification
  if (!verification) return '还没有做完整性验证（cmd::design::verify）'
  if (verification.status !== 'passed') {
    return `上次完整性验证未通过（${verification.status}）；修完 issues 后重新 verify`
  }
  if (verification.revision !== tree.revision) {
    return `完整性验证针对的是 revision ${verification.revision}，树已变到 ${tree.revision}；必须重新 verify`
  }
  return null
}

/** Progress for the panel/model summary, counting every node. */
export function progressOf(tree: DesignTree): {
  total: number
  done: number
  awaiting: number
  skipped: number
} {
  return {
    total: tree.nodes.length,
    done: tree.nodes.filter((node) => node.status === 'done').length,
    awaiting: tree.nodes.filter((node) => node.status === 'awaiting_confirmation').length,
    skipped: tree.nodes.filter((node) => node.status === 'skipped').length,
  }
}

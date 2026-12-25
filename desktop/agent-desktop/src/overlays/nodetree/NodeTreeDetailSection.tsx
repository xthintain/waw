/**
 * Extracted detail/compare/merge helpers and pane wrapper for NodeTreeWorkspace.
 *
 * Keeps the fullscreen workbench orchestration lean while isolating the
 * selected-node detail rail, compare rail, branch chip derivation, and status
 * label formatting.
 */
import { tuiTreeDiff, tuiTreeFile, tuiTreeManifest } from '../../agent/tui-host-api'
import type { TuiTimelineNode, TuiTreeChangeFile } from '../../agent/tui-types'
import { DEMO_TREE_CHANGES } from '../../fixtures'
import type { NodeTreeRow } from '../../lib/node-tree-layout'
import { diffLines } from '../../lib/text-diff'
import { emptyChanges, type ChangesState } from './NodeTreeChanges'
import type { CompareState } from './NodeTreeCompareBar'
import { NodeTreeCompareDetail, NodeTreeDetail, type ForkResult } from './NodeTreeDetail'
import type { DiffViewState } from './NodeTreeDiffView'
import type { MergeNodeRef, MergeSheetState } from './NodeTreeMergeSheet'

/** The shape both the host list and the demo fixture share. */
export type TuiTimelineLike = {
  id: string
  parentId?: string
  branch: string
  seq: number
  message: string
  timeMs: number
  kind: 'native' | 'git'
  restorable: boolean
  sessionId: string | null
  gitSha?: string
  forkedFrom?: { id: string; branch: string }
  mergeSources?: string[]
}

export type WorkbenchNode = Omit<TuiTimelineLike, 'kind'> & { kind: 'native' | 'git' | 'merge' }

export const IDLE_MERGE: MergeSheetState = {
  open: false,
  loading: false,
  applying: false,
  error: '',
  source: null,
  target: null,
  base: null,
  plan: null,
}

export function refOf(
  node: { id: string; seq: number; message: string; branch: string } | undefined,
): MergeNodeRef | null {
  if (!node) return null
  return { id: node.id, seq: node.seq, message: node.message, branch: node.branch }
}

/** A merge node is a native snapshot with extra parents, as far as restore cares. */
export function timelineOf(node: WorkbenchNode): TuiTimelineNode {
  return { ...node, kind: node.kind === 'merge' ? 'native' : node.kind }
}

export function deriveStatusLabel({
  bootPhase,
  branchPhase,
  treeLoading,
  treeLoaded,
  treeBusy,
}: {
  bootPhase?: string
  branchPhase?: string
  treeLoading: boolean
  treeLoaded: boolean
  treeBusy: boolean
}): string | null {
  const phaseLabel =
    bootPhase === 'checking' || bootPhase === 'initializing'
      ? '正在初始化工程树…'
      : bootPhase === 'repairing'
        ? '正在自动修复…'
        : branchPhase === 'checking' || branchPhase === 'consuming'
          ? '正在初始化分支节点…'
          : branchPhase === 'waiting'
            ? '等待任务结束后进入…'
            : null
  if (phaseLabel) return phaseLabel
  if (treeLoading && !treeLoaded) return '正在加载节点…'
  if (treeBusy) return '正在处理项目文件…'
  return null
}

export function buildBranchChips(nodes: TuiTimelineLike[], headBranch?: string) {
  const counts = new Map<string, number>()
  for (const node of nodes) counts.set(node.branch, (counts.get(node.branch) ?? 0) + 1)
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([branch, count]) => ({
      branch,
      count,
      active: branch === headBranch,
    }))
}

export function deriveSelectedChanges({
  selectedNode,
  demo,
  cache,
}: {
  selectedNode: WorkbenchNode | undefined
  demo: boolean
  cache: Map<string, ChangesState>
}): ChangesState {
  if (!selectedNode) return emptyChanges()
  if (demo) {
    const demoChanges = DEMO_TREE_CHANGES[selectedNode.id]
    if (!demoChanges) return emptyChanges()
    return {
      loading: false,
      error: '',
      files: demoChanges.files,
      additions: demoChanges.additions,
      deletions: demoChanges.deletions,
      empty: demoChanges.files.length === 0,
    }
  }
  return cache.get(selectedNode.id) ?? { ...emptyChanges(), loading: true }
}

export async function fetchNodeChanges(
  location: string,
  node: { id: string; parentId?: string },
): Promise<ChangesState> {
  if (node.parentId) {
    const reply = await tuiTreeDiff(location, node.parentId, node.id)
    if (!reply.ok) {
      return { ...emptyChanges(), loading: false, error: reply.message ?? '读取变更失败' }
    }
    const files = reply.files ?? []
    return {
      loading: false,
      error: '',
      files,
      additions: reply.additions ?? 0,
      deletions: reply.deletions ?? 0,
      empty: files.length === 0,
    }
  }
  const reply = await tuiTreeManifest(location, node.id)
  if (!reply.ok) {
    return { ...emptyChanges(), loading: false, error: reply.message ?? '读取文件清单失败' }
  }
  const files: TuiTreeChangeFile[] = (reply.files ?? []).map((file) => ({
    path: file.path,
    status: 'added' as const,
  }))
  return { loading: false, error: '', files, additions: 0, deletions: 0, empty: files.length === 0 }
}

export async function fetchFileDiff(
  location: string,
  target: {
    nodeId: string
    fromId: string | null
    path: string
    status: TuiTreeChangeFile['status']
  },
): Promise<DiffViewState> {
  const read = (nodeId: string) => tuiTreeFile(location, nodeId, target.path, 256_000)
  const beforeReply = target.fromId ? await read(target.fromId) : null
  const afterReply = target.status === 'deleted' ? null : await read(target.nodeId)
  const broken =
    beforeReply?.ok === false ? beforeReply : afterReply?.ok === false ? afterReply : null
  if (broken) {
    return {
      path: target.path,
      loading: false,
      error: broken.message ?? '读取文件失败',
      note: '',
      lines: [],
    }
  }
  if (beforeReply?.binary || afterReply?.binary) {
    return { path: target.path, loading: false, error: '', note: '二进制文件', lines: [] }
  }
  if (beforeReply?.truncated || afterReply?.truncated) {
    return {
      path: target.path,
      loading: false,
      error: '',
      note: '文件过大，只读取了开头部分',
      lines: [],
    }
  }
  const result = diffLines(beforeReply?.text ?? '', afterReply?.text ?? '')
  return {
    path: target.path,
    loading: false,
    error: '',
    note: result.lines.length === 0 ? '文件内容相同' : '',
    lines: result.lines,
  }
}

export function deriveCompareState({
  compareFrom,
  compareTo,
  nodes,
  compareChanges,
}: {
  compareFrom: string | null
  compareTo: string | null
  nodes: TuiTimelineLike[]
  compareChanges: ChangesState
}): {
  fromNode: TuiTimelineLike | undefined
  toNode: TuiTimelineLike | undefined
  state: CompareState | null
} {
  const fromNode = compareFrom ? nodes.find((node) => node.id === compareFrom) : undefined
  const toNode = compareTo ? nodes.find((node) => node.id === compareTo) : undefined
  if (!compareFrom || !fromNode) return { fromNode, toNode, state: null }
  return {
    fromNode,
    toNode,
    state: {
      from: compareFrom,
      to: compareTo,
      fromSeq: fromNode.seq,
      toSeq: toNode?.seq ?? null,
      files: compareChanges.files.length,
      additions: compareChanges.additions,
      deletions: compareChanges.deletions,
      loading: compareChanges.loading,
      error: compareChanges.error,
    },
  }
}

type DetailSectionProps = {
  compareFrom: string | null
  compareFromNode: TuiTimelineLike | undefined
  compareTo: string | null
  compareToNode: TuiTimelineLike | undefined
  compareChanges: ChangesState
  effectiveSelected: string | null
  selectedRow: NodeTreeRow<WorkbenchNode> | null
  selectedNode: WorkbenchNode | undefined
  selectedChanges: ChangesState
  mergeParents: Array<{ id: string; seq: number; message: string }>
  conflictPaths: string[]
  diff: DiffViewState | null
  busy: boolean
  forkSessionId: string | null
  onEnter: (row: NodeTreeRow<WorkbenchNode>) => void
  onRestore: (row: NodeTreeRow<WorkbenchNode>) => void
  onOpenDiff: (nodeId: string, fromId: string | null, file: TuiTreeChangeFile) => void
  onCloseDiff: () => void
  onStopCompare: () => void
  onJump: (nodeId: string) => void
  onMerge: (row: NodeTreeRow<WorkbenchNode>) => void
  onCompare: (row: NodeTreeRow<WorkbenchNode>) => void
  onFork: (row: NodeTreeRow<WorkbenchNode>, message: string) => Promise<ForkResult>
}

export function NodeTreeDetailSection({
  compareFrom,
  compareFromNode,
  compareTo,
  compareToNode,
  compareChanges,
  effectiveSelected,
  selectedRow,
  selectedNode,
  selectedChanges,
  mergeParents,
  conflictPaths,
  diff,
  busy,
  forkSessionId,
  onEnter,
  onRestore,
  onOpenDiff,
  onCloseDiff,
  onStopCompare,
  onJump,
  onMerge,
  onCompare,
  onFork,
}: DetailSectionProps) {
  if (compareFrom && compareFromNode) {
    return (
      <NodeTreeCompareDetail
        from={compareFromNode}
        to={compareToNode ?? null}
        changes={compareChanges}
        diff={diff}
        onOpenFile={(file) => {
          if (!compareTo) return
          onOpenDiff(compareTo, compareFrom, file)
        }}
        onCloseDiff={onCloseDiff}
        onClose={onStopCompare}
      />
    )
  }

  return (
    <NodeTreeDetail
      key={effectiveSelected ?? 'none'}
      row={selectedRow}
      busy={busy}
      forkSessionId={forkSessionId}
      changes={selectedChanges}
      mergeParents={mergeParents}
      conflicts={conflictPaths}
      diff={diff}
      onEnter={onEnter}
      onRestore={onRestore}
      onOpenFile={(file) => {
        if (!selectedNode) return
        onOpenDiff(selectedNode.id, selectedNode.parentId ?? null, file)
      }}
      onCloseDiff={onCloseDiff}
      onJump={onJump}
      onMerge={onMerge}
      onCompare={onCompare}
      onFork={onFork}
    />
  )
}

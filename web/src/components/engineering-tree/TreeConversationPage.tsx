// 工程树节点对话页：从树状图侧栏「选择节点进入此对话」进入，不经过工作区。
import { useCallback, useEffect, useState } from 'react'
import { bindTreeNodeConversation } from '../../lib/tree-chat-session'
import { formatApiError, workspacesApi } from '../../services/api'
import { treeApi } from '../../services/tree-api'
import { useEngineeringTreeStore } from '../../stores/engineering-tree.store'
import { useUiStore } from '../../stores/ui.store'
import { createLogger } from '../../shared/logger'
import '../../styles/gemini-tree.css'
import '../../styles/gemini-tree-widgets.css'
import { decorateNodes, sameRoot } from './tree-display'
import { RecentCommitRail } from './RecentCommitRail'
import { TreeConversationChat } from './TreeConversationChat'

const log = createLogger('TreeConversationPage')
const remote = { layer: 'remote' as const, detail: 'basic' as const }

export function TreeConversationPage() {
  const setView = useUiStore((s) => s.setView)
  const activeWorkspaceId = useUiStore((s) => s.activeWorkspaceId)
  const setActiveWorkspaceId = useUiStore((s) => s.setActiveWorkspaceId)

  const nodes = useEngineeringTreeStore((s) => s.nodes)
  const setNodes = useEngineeringTreeStore((s) => s.setNodes)
  const selectedNodeId = useEngineeringTreeStore((s) => s.selectedNodeId)
  const setSelectedNodeId = useEngineeringTreeStore((s) => s.setSelectedNodeId)
  const currentCheckoutId = useEngineeringTreeStore((s) => s.currentCheckoutId)
  const setCurrentCheckoutId = useEngineeringTreeStore((s) => s.setCurrentCheckoutId)
  const setWorkspace = useEngineeringTreeStore((s) => s.setWorkspace)
  const workspaceRoot = useEngineeringTreeStore((s) => s.workspaceRoot)
  const busy = useEngineeringTreeStore((s) => s.busy)
  const setBusy = useEngineeringTreeStore((s) => s.setBusy)
  const operationPhase = useEngineeringTreeStore((s) => s.operationPhase)
  const setOperationPhase = useEngineeringTreeStore((s) => s.setOperationPhase)
  const setError = useEngineeringTreeStore((s) => s.setError)
  const error = useEngineeringTreeStore((s) => s.error)

  const [stageExit, setStageExit] = useState(false)
  const restoring = operationPhase === 'restoring'

  const loadTree = useCallback(async (): Promise<void> => {
    const list = await workspacesApi.list()
    const picked =
      (activeWorkspaceId ? list.find((p) => p.id === activeWorkspaceId) : undefined) ??
      (workspaceRoot ? list.find((p) => sameRoot(p.primaryRoot, workspaceRoot)) : undefined) ??
      list[0]
    if (!picked?.primaryRoot) {
      throw new Error('没有可用工程树项目')
    }
    setWorkspace(picked.id, picked.primaryRoot)
    if (picked.id && picked.id !== activeWorkspaceId) setActiveWorkspaceId(picked.id)
    const root = picked.primaryRoot
    await treeApi.init({ root }).catch(() => undefined)
    const listed = await treeApi.list(root)
    const decorated = decorateNodes(listed.nodes)
    setNodes(decorated)
    const saved = await treeApi.currentCheckout(root)
    const checkoutId = saved ?? listed.nodes[listed.nodes.length - 1]?.commitId ?? null
    setCurrentCheckoutId(checkoutId)
    if (!selectedNodeId && checkoutId) setSelectedNodeId(checkoutId)
  }, [
    activeWorkspaceId,
    selectedNodeId,
    setActiveWorkspaceId,
    setCurrentCheckoutId,
    setNodes,
    setSelectedNodeId,
    setWorkspace,
    workspaceRoot,
  ])

  useEffect(() => {
    if (nodes.length > 0) return
    void loadTree().catch((e) => setError(formatApiError(e)))
  }, [loadTree, nodes.length, setError])

  useEffect(() => {
    if (!selectedNodeId || !workspaceRoot || !activeWorkspaceId) return
    let cancelled = false
    setBusy(true)
    setOperationPhase('restoring')
    setError(null)
    void bindTreeNodeConversation({
      workspaceId: activeWorkspaceId,
      root: workspaceRoot,
      commitId: selectedNodeId,
    })
      .then(() => {
        if (cancelled) return
        log.info('tree.switch.ui', { ...remote, event: 'tree.switch.ui' })
        setCurrentCheckoutId(selectedNodeId)
      })
      .catch((e) => {
        if (!cancelled) setError(formatApiError(e))
      })
      .finally(() => {
        if (cancelled) return
        setBusy(false)
        setOperationPhase('idle')
        setStageExit(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    activeWorkspaceId,
    selectedNodeId,
    setBusy,
    setCurrentCheckoutId,
    setError,
    setOperationPhase,
    workspaceRoot,
  ])

  async function onSelectCommit(id: string): Promise<void> {
    if (id === selectedNodeId || restoring) return
    setSelectedNodeId(id)
    if (id !== currentCheckoutId) {
      setStageExit(true)
      await new Promise((r) => window.setTimeout(r, 220))
    }
  }

  const selected = nodes.find((n) => n.id === selectedNodeId) ?? null

  return (
    <div className="gemini-tree flex h-full min-h-0 flex-col">
      <header className="gemini-tree__top">
        <div className="gemini-tree__brand">
          <span className="gemini-tree__spark" aria-hidden />
          <div>
            <h1 className="gemini-tree__title">节点对话</h1>
            <p className="gemini-tree__sub">{selected ? selected.message : '从左侧切换最近提交'}</p>
          </div>
        </div>
        <a
          href="/trees"
          className="ui-btn-ghost text-sm"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
            e.preventDefault()
            setView('trees')
          }}
        >
          工程树
        </a>
      </header>

      {restoring ? (
        <div
          className="mx-5 mt-3 rounded-xl border border-[var(--color-accent)]/25 bg-[var(--color-accent-soft)] px-4 py-3 text-sm"
          role="status"
        >
          正在回溯项目文件与对话…
        </div>
      ) : null}
      {error ? (
        <div className="mx-5 mt-3 rounded-xl border border-[var(--color-danger)]/40 bg-[var(--color-danger-soft)] px-4 py-2 text-sm text-[var(--color-danger)]">
          {error}
        </div>
      ) : null}

      <div className="gemini-tree__body gemini-tree__body--chat">
        <aside className="gemini-tree__left">
          <RecentCommitRail
            nodes={nodes}
            selectedId={selectedNodeId}
            currentCheckoutId={currentCheckoutId}
            disabled={restoring || busy}
            onSelect={(id) => void onSelectCommit(id)}
          />
        </aside>
        <section className="gemini-tree__center" aria-label="节点对话">
          <div className={`gemini-tree__stage${stageExit || restoring ? ' is-exit' : ''}`}>
            <TreeConversationChat />
          </div>
        </section>
      </div>
    </div>
  )
}

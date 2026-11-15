import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PlanStage, PlanTodoItem } from '@waw/shared-types'
import {
  tuiPlanAddTodo,
  tuiPlanDeleteTodo,
  tuiPlanSetStatus,
  tuiPlanUpdateTodo,
  type TuiPlanMutationResult,
} from '../agent/tui-host-api'
import {
  canAddChild,
  isClosed,
  isLeaf,
  progressOf,
  stageGroups,
  stageOf,
  todoKind,
  type PlanNode,
} from '../lib/plan-tree'
import {
  getPlanStoreVersion,
  readPlan,
  subscribePlans,
  syncPlanFromServer,
} from '../slash/plan-store'
import { useDesktop } from '../store'
import { SpecIndex } from './SpecIndex'

function statusGlyph(status: PlanTodoItem['status']): string {
  switch (status) {
    case 'completed':
      return '✓'
    case 'in_progress':
      return '…'
    case 'skipped':
      return '–'
    default:
      return '○'
  }
}

interface AddTarget {
  stage: PlanStage
  kind: 'task' | 'group'
  parentId?: string
}

/**
 * Web's PlanPanel, extended for the TUI host: a collapsible TODO strip grouped
 * by stage, with nested sub-tasks / sub-plans.
 *
 * The model still advances the plan through `cmd::plan::*`; this view is the
 * user's edit path (`/plan/todo` on the host). Both go through the same
 * mutations on the host, so a row added here advances exactly like one the model
 * added, and the host's `plan_updated` keeps other clients aligned.
 */
export function PlanPanel() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribePlans, getPlanStoreVersion)
  const plan = readPlan(session.id)
  const [expanded, setExpanded] = useState(false)
  const [showCompleted, setShowCompleted] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [adding, setAdding] = useState<AddTarget | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const active = Boolean(plan && plan.status !== 'cleared')
  const leaves = active
    ? plan!.todos.filter((todo) => todo.mustComplete && isLeaf(plan!.todos, todo))
    : []
  const underway = leaves.filter((todo) => !isClosed(todo))
  const allDone = leaves.length > 0 && underway.length === 0

  // Keep the finished state visible for a moment, then fold away — same as web.
  useEffect(() => {
    if (!active) return
    if (!allDone) {
      setHidden(false)
      return
    }
    const timer = window.setTimeout(() => setHidden(true), 30_000)
    return () => window.clearTimeout(timer)
  }, [active, allDone])

  // Plan switched under us (or cleared): an open add form would edit the wrong plan.
  useEffect(() => {
    setAdding(null)
    setDraft('')
    setConfirmDelete(null)
    setError('')
  }, [session.id, plan?.id])

  if (!plan || !active || hidden) return null

  const current = leaves.find((todo) => todo.status === 'in_progress') ?? null
  const done = leaves.filter(isClosed)
  const headline = current?.title ?? underway[0]?.title ?? null
  const groups = stageGroups(plan.todos)

  const apply = (result: TuiPlanMutationResult): boolean => {
    if (!result.ok) {
      setError(result.message ?? '计划操作失败')
      return false
    }
    syncPlanFromServer(session.id, result.plan ?? null)
    setError('')
    return true
  }

  const mutate = async (run: () => Promise<TuiPlanMutationResult>): Promise<boolean> => {
    setBusy(true)
    try {
      return apply(await run())
    } finally {
      setBusy(false)
    }
  }

  const submitAdd = async () => {
    if (!adding || !draft.trim() || busy) return
    const ok = await mutate(() =>
      tuiPlanAddTodo({
        sessionId: session.id,
        title: draft.trim(),
        kind: adding.kind,
        stage: adding.stage,
        ...(adding.parentId ? { parentId: adding.parentId } : {}),
      }),
    )
    if (ok) {
      setAdding(null)
      setDraft('')
    }
  }

  const toggle = async (todo: PlanTodoItem) => {
    if (busy || !isLeaf(plan.todos, todo)) return
    await mutate(() =>
      tuiPlanUpdateTodo({
        sessionId: session.id,
        todoId: todo.id,
        status: isClosed(todo) ? 'pending' : 'completed',
      }),
    )
  }

  const remove = async (todo: PlanTodoItem) => {
    if (busy) return
    if (confirmDelete !== todo.id) {
      setConfirmDelete(todo.id)
      return
    }
    const ok = await mutate(() => tuiPlanDeleteTodo({ sessionId: session.id, todoId: todo.id }))
    if (ok) setConfirmDelete(null)
  }

  const startAdd = (target: AddTarget) => {
    setAdding(target)
    setDraft('')
    setError('')
  }

  const addForm = (target: AddTarget) =>
    adding && sameTarget(adding, target) ? (
      <li className="plan-add-row">
        <input
          className="plan-add-input"
          autoFocus
          value={draft}
          placeholder={target.kind === 'group' ? '子计划名称' : '新任务'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submitAdd()
            if (event.key === 'Escape') {
              setAdding(null)
              setDraft('')
            }
          }}
        />
        <button
          type="button"
          className="plan-mini"
          disabled={busy}
          onClick={() => void submitAdd()}
        >
          添加
        </button>
        <button
          type="button"
          className="plan-mini"
          onClick={() => {
            setAdding(null)
            setDraft('')
          }}
        >
          取消
        </button>
      </li>
    ) : null

  const renderNode = (node: PlanNode, depth: number): ReactNode => {
    const todo = node.todo
    const group = todoKind(todo) === 'group' || node.children.length > 0
    const closed = isClosed(todo)
    if (closed && !showCompleted) return null
    const progress = group ? progressOf(plan.todos, todo.id) : null
    const childTarget: AddTarget = {
      stage: stageOf(todo),
      kind: 'task',
      parentId: todo.id,
    }
    const childForm = addForm(childTarget)
    return (
      <li key={todo.id} className="plan-branch">
        <div className="plan-todo" data-status={todo.status} data-depth={depth}>
          <button
            type="button"
            className="plan-glyph as-button"
            title={group ? '分组由子项决定完成状态' : closed ? '标记为未完成' : '标记完成'}
            disabled={busy || group}
            onClick={() => void toggle(todo)}
          >
            {statusGlyph(todo.status)}
          </button>
          <span className="plan-todo-title">{todo.title}</span>
          {group ? (
            <span className="plan-chip">
              计划 {progress ? `${progress.done}/${progress.total}` : ''}
            </span>
          ) : null}
          {!group && canAddChild(plan.todos, todo) ? (
            <button
              type="button"
              className="plan-row-action"
              title="添加子任务"
              onClick={() => startAdd(childTarget)}
            >
              + 子项
            </button>
          ) : null}
          <button
            type="button"
            className={confirmDelete === todo.id ? 'plan-row-action danger' : 'plan-row-action'}
            title={group ? '删除分组及其子项' : '删除'}
            disabled={busy}
            onClick={() => void remove(todo)}
          >
            {confirmDelete === todo.id ? '确认删除' : '×'}
          </button>
        </div>
        {node.children.length > 0 ? (
          <ul className="plan-branches">
            {node.children.map((child) => renderNode(child, depth + 1))}
          </ul>
        ) : null}
        {childForm ? <ul className="plan-branches">{childForm}</ul> : null}
      </li>
    )
  }

  return (
    <aside className="plan-panel" data-testid="plan-panel">
      <button
        type="button"
        className="plan-head"
        onClick={() => setExpanded((value) => !value)}
        title={expanded ? '收起 TODO 清单' : '展开 TODO 清单'}
      >
        <span className="plan-caret" aria-hidden>
          {expanded ? '▾' : '▸'}
        </span>
        <span className="plan-head-text">
          <span className="plan-title">TODO 清单 · {plan.title}</span>
          <span className="plan-sub">
            进度 {done.length}/{leaves.length} · {plan.kind}/{plan.weight ?? 'standard'}
            {headline ? ` · 当前：${headline}` : ''}
          </span>
        </span>
      </button>

      {expanded ? (
        <>
          <div className="plan-body">
            {groups.length === 0 ? <p className="plan-empty">暂无 TODO 项</p> : null}
            {groups.map((group) => (
              <section key={group.stage} className="plan-stage" data-stage={group.stage}>
                <header className="plan-stage-head">
                  <span className="plan-stage-label">{group.label}</span>
                  <span className="plan-stage-key">{group.stage}</span>
                  <span className="plan-stage-actions">
                    <button
                      type="button"
                      className="plan-mini"
                      disabled={busy}
                      onClick={() => startAdd({ stage: group.stage, kind: 'task' })}
                    >
                      + 任务
                    </button>
                    <button
                      type="button"
                      className="plan-mini"
                      disabled={busy}
                      onClick={() => startAdd({ stage: group.stage, kind: 'group' })}
                    >
                      + 子计划
                    </button>
                  </span>
                </header>
                <ul className="plan-todos">
                  {group.roots.map((node) => renderNode(node, 0))}
                  {addForm({ stage: group.stage, kind: 'task' })}
                  {addForm({ stage: group.stage, kind: 'group' })}
                </ul>
              </section>
            ))}
          </div>

          <SpecIndex />

          <div className="plan-foot">
            {done.length > 0 ? (
              <button
                type="button"
                className="plan-toggle"
                onClick={() => setShowCompleted((value) => !value)}
              >
                {showCompleted ? '▾ 收起已完成' : `▸ 显示 ${done.length} 项已完成`}
              </button>
            ) : null}
            <span className="plan-foot-actions">
              <button
                type="button"
                className="plan-toggle"
                disabled={busy}
                onClick={() =>
                  void mutate(() => tuiPlanSetStatus({ sessionId: session.id, status: 'done' }))
                }
              >
                完成计划
              </button>
              <button
                type="button"
                className="plan-toggle danger"
                disabled={busy}
                onClick={() =>
                  void mutate(() => tuiPlanSetStatus({ sessionId: session.id, status: 'cleared' }))
                }
              >
                清除
              </button>
            </span>
          </div>
          {error ? <p className="plan-error">{error}</p> : null}
        </>
      ) : null}
    </aside>
  )
}

function sameTarget(a: AddTarget, b: AddTarget): boolean {
  return a.kind === b.kind && a.stage === b.stage && (a.parentId ?? '') === (b.parentId ?? '')
}

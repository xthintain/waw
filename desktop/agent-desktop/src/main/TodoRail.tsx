import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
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
  stageOf,
  todoKind,
  type PlanNode,
} from '../lib/plan-tree'
import {
  derivedStatus,
  nodeVisible,
  planWeightLabel,
  railHeadline,
  railStages,
} from '../lib/plan-rail'
import {
  getPlanStoreVersion,
  readPlan,
  subscribePlans,
  syncPlanFromServer,
} from '../slash/plan-store'
import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'
import { SpecIndex } from './SpecIndex'

const HIDE_DONE_AFTER_MS = 30_000
const DRAWER_ID = 'todo-drawer'

interface AddTarget {
  stage: PlanStage
  kind: 'task' | 'group'
  parentId?: string
}

function statusGlyph(status: PlanTodoItem['status']): string {
  switch (status) {
    case 'completed':
      return '✓'
    case 'in_progress':
      return '●'
    case 'skipped':
      return '–'
    default:
      return '○'
  }
}

function tickState(status: PlanTodoItem['status']): string {
  switch (status) {
    case 'completed':
      return 'done'
    case 'in_progress':
      return 'doing'
    case 'skipped':
      return 'skipped'
    default:
      return 'pending'
  }
}

/**
 * The plan as one rail above the run status and composer, opening upward into
 * a drawer.
 *
 * The closed rail answers three questions without a click: which stage is being
 * worked through, which item is next, and how far the plan is. The drawer is
 * the user's edit path (`/plan/todo` on the host); the model advances the same
 * rows through `cmd::plan::*`, so both ends stay aligned through the host's
 * `plan_updated`.
 */
export function TodoRail() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribePlans, getPlanStoreVersion)
  const plan = readPlan(session.id)
  const [open, setOpen] = useState(false)
  const [showCompleted, setShowCompleted] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [adding, setAdding] = useState<AddTarget | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const rootRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  const active = Boolean(plan && plan.status !== 'cleared')
  const leaves = active
    ? plan!.todos.filter((todo) => todo.mustComplete && isLeaf(plan!.todos, todo))
    : []
  const underway = leaves.filter((todo) => !isClosed(todo))
  const allDone = leaves.length > 0 && underway.length === 0
  const head = plan ? railHeadline(plan.todos, plan.title) : null
  const stages = plan ? railStages(plan.todos) : []
  const done = leaves.filter(isClosed)

  // Keep the finished state visible for a moment, then fold away — same as web.
  useEffect(() => {
    if (!active) return
    if (!allDone) {
      setHidden(false)
      return
    }
    const timer = window.setTimeout(() => setHidden(true), HIDE_DONE_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [active, allDone])

  // Plan switched under us (or cleared): an open add form would edit the wrong plan.
  useEffect(() => {
    setOpen(false)
    setAdding(null)
    setDraft('')
    setConfirmDelete(null)
    setError('')
  }, [session.id, plan?.id])

  // Closed when the click lands outside the rail or the user presses Escape.
  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent): void => {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // Esc closes the drawer; the shell's Esc binding must not also fire.
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  // Opening the drawer centers the running item; the rail never pans the list
  // by itself, so a reader scrolling elsewhere is not yanked back.
  useLayoutEffect(() => {
    if (!open) return
    const body = bodyRef.current
    const row = body?.querySelector<HTMLElement>('.todo-row[data-status="in_progress"]')
    if (!body || !row) return
    const box = body.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    const target = rect.top - box.top + body.scrollTop - (body.clientHeight - rect.height) / 2
    const max = Math.max(0, body.scrollHeight - body.clientHeight)
    body.scrollTop = Math.max(0, Math.min(max, target))
  }, [open, head?.current?.id])

  // The slot stays mounted even with nothing to show: a plugin contribution to
  // `chat.plan` must render whether or not this conversation has a plan, as it
  // did when the slot lived in the transcript.
  if (!plan || !active || hidden || !head) return <UiSlot id="chat.plan" />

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

  const addForm = (target: AddTarget) => {
    if (!adding || !sameTarget(adding, target)) return null
    return (
      <li className="todo-add">
        <input
          className="todo-add-input"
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
          className="todo-mini"
          disabled={busy}
          onClick={() => void submitAdd()}
        >
          添加
        </button>
        <button
          type="button"
          className="todo-mini"
          onClick={() => {
            setAdding(null)
            setDraft('')
          }}
        >
          取消
        </button>
      </li>
    )
  }

  const renderNode = (node: PlanNode): ReactNode => {
    if (!nodeVisible(node, showCompleted)) return null
    const todo = node.todo
    const group = todoKind(todo) === 'group' || node.children.length > 0
    const status = group ? derivedStatus(node) : todo.status
    const progress = group ? progressOf(plan.todos, todo.id) : null
    const childTarget: AddTarget = {
      stage: stageOf(todo),
      kind: 'task',
      parentId: todo.id,
    }
    const childForm = addForm(childTarget)
    return (
      <li key={todo.id} className="todo-branch">
        <div className="todo-row" data-status={status}>
          <button
            type="button"
            className="todo-mark"
            title={group ? '分组由子项决定完成状态' : isClosed(todo) ? '标记为未完成' : '标记完成'}
            aria-label={
              group ? '分组由子项决定完成状态' : isClosed(todo) ? '标记为未完成' : '标记完成'
            }
            disabled={busy || group}
            onClick={() => void toggle(todo)}
          >
            {statusGlyph(status)}
          </button>
          <span className="todo-text">{todo.title}</span>
          {group ? (
            <span className="todo-chip">
              计划 {progress ? `${progress.done}/${progress.total}` : ''}
            </span>
          ) : null}
          <span className="todo-actions">
            {!group && canAddChild(plan.todos, todo) ? (
              <button
                type="button"
                className="todo-act"
                title="添加子任务"
                aria-label="添加子任务"
                onClick={() => startAdd(childTarget)}
              >
                +
              </button>
            ) : null}
            <button
              type="button"
              className={confirmDelete === todo.id ? 'todo-act danger wide' : 'todo-act danger'}
              title={group ? '删除分组及其子项' : '删除'}
              aria-label={group ? '删除分组及其子项' : '删除'}
              disabled={busy}
              onClick={() => void remove(todo)}
            >
              {confirmDelete === todo.id ? '确认删除' : '×'}
            </button>
          </span>
        </div>
        {node.children.length > 0 || childForm ? (
          <ul className="todo-children">
            {node.children.map((child) => renderNode(child))}
            {childForm}
          </ul>
        ) : null}
      </li>
    )
  }

  const anythingVisible = stages.some((stage) =>
    stage.roots.some((node) => nodeVisible(node, showCompleted)),
  )

  return (
    <UiSlot id="chat.plan">
      <section
        ref={rootRef}
        className="todo-rail"
        data-state={head.allDone ? 'done' : 'doing'}
        data-testid="plan-panel"
      >
        <div
          className="todo-drawer"
          id={DRAWER_ID}
          role="dialog"
          aria-label="TODO 清单"
          hidden={!open}
        >
          <div className="todo-drawer-head">
            <span className="todo-drawer-title">{plan.title}</span>
            <span className="todo-drawer-chip">
              {plan.kind} · {planWeightLabel(plan.weight)}
            </span>
            <span className="todo-drawer-count">
              {done.length}/{head.leaves.length}
            </span>
          </div>
          <div className="todo-drawer-body" ref={bodyRef}>
            {stages.map((stage) => {
              if (!stage.roots.some((node) => nodeVisible(node, showCompleted))) return null
              return (
                <section key={stage.stage} className="todo-stage" data-stage={stage.stage}>
                  <header className="todo-stage-head">
                    <span className="todo-stage-tag" data-stage={stage.stage}>
                      {stage.label}
                    </span>
                    <span className="todo-stage-count">
                      {stage.done}/{stage.total}
                    </span>
                    <span className="todo-stage-actions">
                      <button
                        type="button"
                        className="todo-mini"
                        disabled={busy}
                        onClick={() => startAdd({ stage: stage.stage, kind: 'task' })}
                      >
                        + 任务
                      </button>
                      <button
                        type="button"
                        className="todo-mini"
                        disabled={busy}
                        onClick={() => startAdd({ stage: stage.stage, kind: 'group' })}
                      >
                        + 子计划
                      </button>
                    </span>
                  </header>
                  <ul className="todo-rows">
                    {stage.roots.map((node) => renderNode(node))}
                    {addForm({ stage: stage.stage, kind: 'task' })}
                    {addForm({ stage: stage.stage, kind: 'group' })}
                  </ul>
                </section>
              )
            })}
            {!anythingVisible ? <p className="todo-empty">没有未完成项</p> : null}
            <SpecIndex />
          </div>
          <div className="todo-drawer-foot">
            {done.length > 0 ? (
              <button
                type="button"
                className="todo-foot-btn"
                onClick={() => setShowCompleted((value) => !value)}
              >
                {showCompleted ? '▾ 收起已完成' : `▸ 显示 ${done.length} 项已完成`}
              </button>
            ) : null}
            <span className="todo-foot-spacer" />
            <button
              type="button"
              className="todo-foot-btn"
              disabled={busy}
              onClick={() =>
                void mutate(() => tuiPlanSetStatus({ sessionId: session.id, status: 'done' }))
              }
            >
              完成计划
            </button>
            <button
              type="button"
              className="todo-foot-btn danger"
              disabled={busy}
              onClick={() =>
                void mutate(() => tuiPlanSetStatus({ sessionId: session.id, status: 'cleared' }))
              }
            >
              清除
            </button>
          </div>
          {error ? (
            <p className="todo-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <button
          type="button"
          className="todo-rail-head"
          aria-expanded={open}
          aria-controls={DRAWER_ID}
          onClick={() => setOpen((value) => !value)}
          title={open ? '收起 TODO 清单' : '展开 TODO 清单'}
        >
          <span className="todo-ticks" aria-hidden="true">
            {stages.map((stage, index) => (
              <Fragment key={stage.stage}>
                {index > 0 ? <span className="todo-tick-gap" /> : null}
                {stage.leaves.map((todo) => (
                  <span
                    key={todo.id}
                    className="todo-tick"
                    data-state={tickState(todo.status)}
                    title={todo.title}
                  />
                ))}
              </Fragment>
            ))}
          </span>
          <span className="todo-now">
            <span className="todo-stage-tag" data-stage={head.stage}>
              {head.stageLabel}
            </span>
            <span className="todo-now-title">{head.title}</span>
          </span>
          <span className="todo-count">
            <b>{done.length}</b>/{head.leaves.length}
          </span>
          <svg className="todo-caret" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M4 10l4-4 4 4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </section>
    </UiSlot>
  )
}

function sameTarget(a: AddTarget, b: AddTarget): boolean {
  return a.kind === b.kind && a.stage === b.stage && (a.parentId ?? '') === (b.parentId ?? '')
}

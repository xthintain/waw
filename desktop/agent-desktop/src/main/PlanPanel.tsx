import { useEffect, useState, useSyncExternalStore } from 'react'
import type { PlanTodoItem } from '@waw/shared-types'
import { getPlanStoreVersion, readPlan, subscribePlans } from '../slash/plan-store'
import { useDesktop } from '../store'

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

/**
 * Web's PlanPanel: a collapsible TODO strip driven by `plan_updated`. The plan
 * itself lives in the TUI plugin's store and is advanced by model tool calls,
 * so this view has no edit controls — it only reflects progress.
 */
export function PlanPanel() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribePlans, getPlanStoreVersion)
  const plan = readPlan(session.id)
  const [expanded, setExpanded] = useState(false)
  const [showCompleted, setShowCompleted] = useState(false)
  const [hidden, setHidden] = useState(false)

  const active = Boolean(plan && plan.status !== 'cleared')
  const must = active
    ? [...plan!.todos].filter((todo) => todo.mustComplete).sort((a, b) => a.order - b.order)
    : []
  const underway = must.filter((todo) => todo.status !== 'completed' && todo.status !== 'skipped')
  const allDone = must.length > 0 && underway.length === 0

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

  if (!plan || !active || hidden) return null

  const current = must.find((todo) => todo.status === 'in_progress') ?? null
  const done = must.filter((todo) => todo.status === 'completed' || todo.status === 'skipped')
  const headline = current?.title ?? underway[0]?.title ?? null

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
            进度 {done.length}/{must.length}
            {headline ? ` · 当前：${headline}` : ''}
          </span>
        </span>
      </button>
      {expanded ? (
        <ol className="plan-todos">
          {underway.map((todo) => (
            <li key={todo.id} className="plan-todo" data-status={todo.status}>
              <span className="plan-glyph" aria-hidden>
                {statusGlyph(todo.status)}
              </span>
              <span>{todo.title}</span>
            </li>
          ))}
          {showCompleted
            ? done.map((todo) => (
                <li key={todo.id} className="plan-todo is-done" data-status={todo.status}>
                  <span className="plan-glyph" aria-hidden>
                    {statusGlyph(todo.status)}
                  </span>
                  <span>{todo.title}</span>
                </li>
              ))
            : done.length > 0 && (
                <li>
                  <button
                    type="button"
                    className="plan-toggle"
                    onClick={() => setShowCompleted(true)}
                  >
                    ▸ 显示 {done.length} 项已完成
                  </button>
                </li>
              )}
          {must.length === 0 ? <li className="plan-empty">暂无 TODO 项</li> : null}
        </ol>
      ) : null}
      {expanded && done.length > 0 && showCompleted ? (
        <button type="button" className="plan-toggle" onClick={() => setShowCompleted(false)}>
          ▾ 收起已完成
        </button>
      ) : null}
    </aside>
  )
}

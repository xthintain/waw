import { useEffect, useState } from 'react'
import type { PlanTodoItem, PlanTodoStatus, SessionPlan } from '@waw/shared-types'
import { readPlan } from '../../lib/slash/plan-store'
import { ConfirmDialog } from '../ui/ConfirmDialog'

function statusLabel(s: PlanTodoItem['status']): string {
  switch (s) {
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

export type PlanPanelControl = {
  action: 'update_todo' | 'delete_todo' | 'clear' | 'done'
  todoId?: string
  todoTitle?: string
  todoStatus?: PlanTodoStatus
  message: string
}

type PendingConfirm = { kind: 'clear' } | { kind: 'delete_todo'; todo: PlanTodoItem } | null

export function PlanPanel({
  plan: planProp,
  sessionId,
  onPlanControl,
}: {
  plan?: SessionPlan | null
  /** 当前会话 id：兜底从按会话缓存读取时使用 */
  sessionId?: string | null
  onPlanControl?: (payload: PlanPanelControl) => void
}) {
  const [plan, setPlan] = useState<SessionPlan | null>(() => planProp ?? readPlan(sessionId))
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [pending, setPending] = useState<PendingConfirm>(null)
  const [expanded, setExpanded] = useState(false)
  const [showCompleted, setShowCompleted] = useState(false)
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    if (planProp !== undefined) {
      setPlan(planProp)
      return
    }
    const tick = () => setPlan(readPlan(sessionId))
    tick()
    const id = window.setInterval(tick, 800)
    return () => clearInterval(id)
  }, [planProp, sessionId])

  const planActive = Boolean(plan && plan.status !== 'cleared')
  const must = planActive
    ? [...plan!.todos].filter((t) => t.mustComplete).sort((a, b) => a.order - b.order)
    : []
  const underway = must.filter((t) => t.status !== 'completed' && t.status !== 'skipped')
  const allDone = must.length > 0 && underway.length === 0

  // 全部 must-do 完成（completed/skipped）后，保持 30s 展示完成态，然后自动隐藏。
  // 须放在任何 early return 之前，避免 hooks 数量随 plan 有无变化。
  useEffect(() => {
    if (!planActive) return
    if (!allDone) {
      setHidden(false)
      return
    }
    const timer = window.setTimeout(() => setHidden(true), 30_000)
    return () => clearTimeout(timer)
  }, [allDone, planActive])

  if (!plan || !planActive) return null
  if (hidden) return null

  const current = must.find((t) => t.status === 'in_progress') ?? null
  const done = must.filter((t) => t.status === 'completed' || t.status === 'skipped')
  const doneCount = done.length
  const foldHeadline = current?.title ?? underway[0]?.title ?? null

  return (
    <aside className="border-b bg-slate-50 px-4 py-2 text-sm">
      {/* 头部：始终可见的进度一行（默认折叠态） */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="min-w-0 flex-1 text-left"
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? '收起 TODO 清单' : '展开 TODO 清单'}
        >
          <p className="truncate font-medium text-slate-900">
            <span className="mr-1 inline-block w-3 text-slate-400">{expanded ? '▾' : '▸'}</span>
            TODO 清单 · {plan.title}
          </p>
          <p className="text-xs text-slate-500">
            进度 {doneCount}/{must.length}
            {foldHeadline ? (
              <span className="ml-1 text-slate-400">· 当前：{foldHeadline}</span>
            ) : null}
            {expanded ? '（点击收起）' : '（点击展开）'}
          </p>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100"
            onClick={() => onPlanControl?.({ action: 'done', message: '已标记 TODO 清单完成' })}
          >
            完成
          </button>
          <button
            type="button"
            className="rounded border border-red-200 bg-white px-2 py-0.5 text-[11px] text-red-700 hover:bg-red-50"
            onClick={() => setPending({ kind: 'clear' })}
          >
            清除
          </button>
        </div>
      </div>

      {expanded ? (
        <>
          <ol className="mt-2 max-h-48 space-y-1 overflow-auto">
            {underway.map((t) => (
              <PlanRow
                key={t.id}
                t={t}
                editingId={editingId}
                editTitle={editTitle}
                setEditingId={setEditingId}
                setEditTitle={setEditTitle}
                onPlanControl={onPlanControl}
                onDelete={() => setPending({ kind: 'delete_todo', todo: t })}
              />
            ))}
            {showCompleted ? (
              done.map((t) => (
                <PlanRow
                  key={t.id}
                  t={t}
                  editingId={editingId}
                  editTitle={editTitle}
                  setEditingId={setEditingId}
                  setEditTitle={setEditTitle}
                  onPlanControl={onPlanControl}
                  onDelete={() => setPending({ kind: 'delete_todo', todo: t })}
                />
              ))
            ) : done.length > 0 ? (
              <li className="px-1 py-0.5">
                <button
                  type="button"
                  className="text-[11px] text-slate-400 hover:text-slate-600"
                  onClick={() => setShowCompleted(true)}
                >
                  ▸ 显示 {done.length} 项已完成
                </button>
              </li>
            ) : null}
            {must.length === 0 ? (
              <li className="px-1 py-0.5 text-xs text-slate-400">暂无 TODO 项</li>
            ) : null}
          </ol>
          {done.length > 0 && showCompleted ? (
            <div className="mt-1">
              <button
                type="button"
                className="text-[11px] text-slate-400 hover:text-slate-600"
                onClick={() => setShowCompleted(false)}
              >
                ▾ 收起已完成
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      <ConfirmDialog
        open={pending?.kind === 'clear'}
        title="清除 TODO 清单"
        message="清除整个清单并退出 Plan 模式？后续对话将不再续跑 TODO。"
        confirmLabel="清除"
        danger
        onCancel={() => setPending(null)}
        onConfirm={() => {
          onPlanControl?.({ action: 'clear', message: '已清除 TODO 清单' })
          setPending(null)
        }}
      />
      <ConfirmDialog
        open={pending?.kind === 'delete_todo'}
        title="删除 TODO"
        message={pending?.kind === 'delete_todo' ? `删除 TODO「${pending.todo.title}」？` : ''}
        confirmLabel="删除"
        danger
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending?.kind === 'delete_todo') {
            onPlanControl?.({
              action: 'delete_todo',
              todoId: pending.todo.id,
              message: `已删除 TODO ${pending.todo.order}`,
            })
          }
          setPending(null)
        }}
      />
    </aside>
  )
}

function PlanRow({
  t,
  editingId,
  editTitle,
  setEditingId,
  setEditTitle,
  onPlanControl,
  onDelete,
}: {
  t: PlanTodoItem
  editingId: string | null
  editTitle: string
  setEditingId: (id: string | null) => void
  setEditTitle: (s: string) => void
  onPlanControl?: (payload: PlanPanelControl) => void
  onDelete: () => void
}) {
  const isCurrent = t.status === 'in_progress'
  return (
    <li
      key={t.id}
      className={`rounded px-1 py-0.5 ${isCurrent ? 'bg-sky-50 ring-1 ring-sky-200' : ''}`}
    >
      {editingId === t.id ? (
        <div className="flex items-center gap-1">
          <input
            className="ui-field flex-1 text-sm"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                onPlanControl?.({
                  action: 'update_todo',
                  todoId: t.id,
                  todoTitle: editTitle.trim() || t.title,
                  message: `已编辑 TODO ${t.order}`,
                })
                setEditingId(null)
              }
              if (e.key === 'Escape') setEditingId(null)
            }}
          />
          <button
            type="button"
            className="text-xs text-sky-700"
            onClick={() => {
              onPlanControl?.({
                action: 'update_todo',
                todoId: t.id,
                todoTitle: editTitle.trim() || t.title,
                message: `已编辑 TODO ${t.order}`,
              })
              setEditingId(null)
            }}
          >
            保存
          </button>
          <button
            type="button"
            className="text-xs text-slate-500"
            onClick={() => setEditingId(null)}
          >
            取消
          </button>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <span className="mt-0.5 w-4 shrink-0 text-center font-mono text-xs text-slate-600">
            {statusLabel(t.status)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="text-slate-800">
              {t.order}. {t.title}
              {isCurrent ? (
                <span className="ml-1 text-[10px] font-medium text-sky-700">当前</span>
              ) : null}
            </span>
            <span className="mt-0.5 block truncate font-mono text-[10px] text-slate-400">
              {t.scaffoldStep} · #{t.detailAnchor}
            </span>
          </span>
          <span className="flex shrink-0 gap-1">
            <button
              type="button"
              className="text-[11px] text-slate-500 hover:text-slate-800"
              onClick={() => {
                setEditingId(t.id)
                setEditTitle(t.title)
              }}
            >
              编辑
            </button>
            <button
              type="button"
              className="text-[11px] text-red-600 hover:text-red-800"
              onClick={onDelete}
            >
              删除
            </button>
          </span>
        </div>
      )}
    </li>
  )
}

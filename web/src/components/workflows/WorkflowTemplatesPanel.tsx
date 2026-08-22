// 工作流 · 模板库：卡片运行 → 新建会话 + workflow::fill_run；新建/编辑走画布
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { WorkflowTemplate } from '@waw/shared-types'
import { formatApiError, workflowsApi } from '../../services/api'
import { useUiStore } from '../../stores/ui.store'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { WorkflowCanvasEditor } from './canvas'

type EditorState =
  | { open: false }
  | { open: true; mode: 'create' }
  | { open: true; mode: 'edit'; template: WorkflowTemplate }

function summarizeTypes(prompt: WorkflowTemplate['prompt']): string[] {
  const counts = new Map<string, number>()
  for (const node of Object.values(prompt)) {
    const t = node.class_type || 'Unknown'
    counts.set(t, (counts.get(t) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t, n]) => (n > 1 ? `${t}×${n}` : t))
}

function formatUpdated(iso: string): string {
  try {
    return new Date(iso).toLocaleString()
  } catch {
    return iso
  }
}

export function WorkflowTemplatesPanel() {
  const bumpSessionList = useUiStore((s) => s.bumpSessionList)
  const openChatSession = useUiStore((s) => s.openChatSession)
  const setPendingKickoff = useUiStore((s) => s.setPendingKickoff)
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([])
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState>({ open: false })
  const [launchingId, setLaunchingId] = useState<string | null>(null)
  const [pendingRemoveId, setPendingRemoveId] = useState<string | null>(null)
  const hasLoadedRef = useRef(false)

  const refresh = useCallback(async () => {
    const soft = hasLoadedRef.current
    if (soft) setRefreshing(true)
    else setInitialLoading(true)
    setErr(null)
    try {
      setTemplates(await workflowsApi.listTemplates())
      hasLoadedRef.current = true
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setInitialLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const totalNodes = useMemo(
    () => templates.reduce((n, t) => n + Object.keys(t.prompt).length, 0),
    [templates],
  )

  const onRemove = async (id: string) => {
    setPendingRemoveId(id)
  }

  const confirmRemove = async () => {
    const id = pendingRemoveId
    setPendingRemoveId(null)
    if (!id) return
    try {
      setTemplates((prev) => prev.filter((t) => t.id !== id))
      await workflowsApi.removeTemplate(id)
      await refresh()
    } catch (e) {
      setErr(formatApiError(e))
      await refresh()
    }
  }

  const onLaunch = async (t: WorkflowTemplate) => {
    setErr(null)
    setLaunchingId(t.id)
    try {
      const result = await workflowsApi.launchTemplate(t.id)
      const slotHint =
        result.fillSlots.length > 0
          ? result.fillSlots.map((s) => `${s.label} (${s.key})`).join('、')
          : '（无槽位，可直接 workflow::fill_run）'
      const kickoff = [
        `已基于工作流模板「${result.template.name}」新建会话。`,
        `可填槽位：${slotHint}`,
        '根据我的需求填写可编辑入参，并调用工具 workflow::fill_run 提交运行。',
      ].join('\n')
      setPendingKickoff({ sessionId: result.session.id, text: kickoff })
      bumpSessionList()
      openChatSession(result.session.id)
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setLaunchingId(null)
    }
  }

  if (editor.open) {
    return (
      <WorkflowCanvasEditor
        key={editor.mode === 'create' ? 'create' : editor.template.id}
        mode={editor.mode}
        template={editor.mode === 'edit' ? editor.template : null}
        onClose={(didSave) => {
          setEditor({ open: false })
          if (didSave) void refresh()
        }}
      />
    )
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-4 text-sm text-[var(--color-ink-muted)]">
          <span>
            模板{' '}
            <strong className="tabular-nums text-[var(--color-ink)]">
              {initialLoading && templates.length === 0 ? '—' : templates.length}
            </strong>
            {refreshing ? <span className="ml-1 text-xs">同步中</span> : null}
          </span>
          <span>
            节点合计{' '}
            <strong className="tabular-nums text-[var(--color-ink)]">
              {initialLoading && templates.length === 0 ? '—' : totalNodes}
            </strong>
          </span>
          <span className="text-xs">运行：新建会话 · workflow::fill_run</span>
        </div>
        <button
          type="button"
          className="ui-btn-primary shrink-0"
          onClick={() => setEditor({ open: true, mode: 'create' })}
        >
          新建模板
        </button>
      </div>

      {initialLoading && templates.length === 0 && (
        <div className="mb-4 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 py-3 text-sm text-[var(--color-ink-muted)]">
          正在加载模板…
        </div>
      )}
      {err && (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {err}
        </div>
      )}

      {!initialLoading && templates.length === 0 && (
        <div className="flex min-h-[18rem] flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--color-line-strong)] bg-[var(--color-panel)]/60 px-6 py-12 text-center">
          <div className="text-base font-medium text-[var(--color-ink)]">暂无已保存模板</div>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-[var(--color-ink-muted)]">
            在画布上拖拽节点并连线，保存为模板后可一键运行。
          </p>
          <button
            type="button"
            className="ui-btn-primary mt-5"
            onClick={() => setEditor({ open: true, mode: 'create' })}
          >
            新建模板
          </button>
        </div>
      )}

      {templates.length > 0 && (
        <ul
          className={`grid grid-cols-1 gap-4 transition-opacity duration-200 md:grid-cols-2 xl:grid-cols-3 ${
            refreshing ? 'opacity-75' : 'opacity-100'
          }`}
        >
          {templates.map((t) => {
            const nodeCount = Object.keys(t.prompt).length
            const types = summarizeTypes(t.prompt).slice(0, 6)
            const launching = launchingId === t.id
            return (
              <li
                key={t.id}
                className="flex flex-col overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-[0_1px_0_rgb(18_22_28_/0.04)]"
              >
                <div className="h-1.5 w-full bg-gradient-to-r from-[var(--color-accent)] to-[var(--color-accent-soft)]" />
                <div className="flex flex-1 flex-col p-5">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="min-w-0 text-base font-semibold leading-snug text-[var(--color-ink)]">
                      {t.name}
                    </h3>
                    <span className="shrink-0 rounded-md bg-[var(--color-panel)] px-2 py-0.5 font-mono text-xs tabular-nums text-[var(--color-ink-muted)]">
                      {nodeCount} 节点
                    </span>
                  </div>
                  <p className="mt-2 line-clamp-2 min-h-[2.5rem] text-sm leading-relaxed text-[var(--color-ink-muted)]">
                    {t.description?.trim() || '无说明'}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {types.map((label) => (
                      <span
                        key={label}
                        className="rounded-md bg-[var(--color-panel)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--color-ink-muted)] ring-1 ring-[var(--color-line)]"
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                  <div className="mt-auto pt-4 text-xs text-[var(--color-ink-muted)]">
                    更新于 {formatUpdated(t.updatedAt)}
                  </div>
                  <div className="mt-3 flex gap-2 border-t border-[var(--color-line)] pt-3">
                    <button
                      type="button"
                      className="ui-btn-primary flex-1"
                      disabled={launching}
                      onClick={() => void onLaunch(t)}
                    >
                      {launching ? '启动中…' : '运行'}
                    </button>
                    <button
                      type="button"
                      className="ui-btn-ghost flex-1"
                      onClick={() => setEditor({ open: true, mode: 'edit', template: t })}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="ui-btn-danger"
                      onClick={() => void onRemove(t.id)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              </li>
            )
          })}
          <li>
            <button
              type="button"
              onClick={() => setEditor({ open: true, mode: 'create' })}
              className="flex h-full min-h-[14rem] w-full flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--color-line-strong)] bg-[var(--color-panel)]/40 px-4 text-center transition hover:border-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]/40"
            >
              <span className="text-sm font-medium text-[var(--color-ink)]">+ 新建模板</span>
              <span className="mt-1 text-xs text-[var(--color-ink-muted)]">打开画布编辑器</span>
            </button>
          </li>
        </ul>
      )}

      <ConfirmDialog
        open={pendingRemoveId != null}
        title="删除模板"
        message="删除该模板？"
        confirmLabel="删除"
        danger
        onCancel={() => setPendingRemoveId(null)}
        onConfirm={() => void confirmRemove()}
      />
    </div>
  )
}

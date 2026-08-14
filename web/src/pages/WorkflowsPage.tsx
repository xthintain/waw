// 工作流父页：模板库 / 运行历史（全宽用满主区）
import { useEffect, useState } from 'react'
import { TabPane } from '../components/ui/ViewPane'
import { WorkflowTemplatesPanel } from '../components/workflows/WorkflowTemplatesPanel'
import { WorkflowRunsHistoryPanel } from '../components/workflows/WorkflowRunsHistoryPanel'
import { useUiStore } from '../stores/ui.store'

type WorkflowsTab = 'templates' | 'history'

const TABS: { id: WorkflowsTab; label: string; hint: string }[] = [
  { id: 'templates', label: '模板', hint: '保存与一键运行' },
  { id: 'history', label: '运行历史', hint: '分节点进度与脚本' },
]

export function WorkflowsPage() {
  const view = useUiStore((s) => s.view)
  const pageActive = view === 'workflows'
  const [tab, setTab] = useState<WorkflowsTab>('templates')
  const [seenHistory, setSeenHistory] = useState(false)

  useEffect(() => {
    if (tab === 'history') setSeenHistory(true)
  }, [tab])

  return (
    <div className="-m-2 flex h-[calc(100vh-2rem)] min-h-0 w-[calc(100%+1rem)] max-w-none flex-col sm:-m-4 sm:h-[calc(100vh-2.5rem)] sm:w-[calc(100%+2rem)]">
      <header className="mb-3 shrink-0 overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)]">
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <p className="text-xs font-medium tracking-wide text-[var(--color-accent)]">
              WORKFLOWS
            </p>
            <h2 className="mt-0.5 text-xl font-semibold tracking-tight text-[var(--color-ink)] sm:text-2xl">
              工作流
            </h2>
            <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
              模板运行与历史回看：节点分开展示，脚本内容在右侧侧栏。
            </p>
          </div>
          <div className="flex gap-1">
            {TABS.map((t) => {
              const active = tab === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={
                    active
                      ? 'rounded-lg bg-[var(--color-surface)] px-3 py-2 text-left shadow-sm ring-1 ring-[var(--color-line)]'
                      : 'rounded-lg px-3 py-2 text-left hover:bg-[var(--color-surface)]/70'
                  }
                >
                  <div
                    className={
                      active
                        ? 'text-sm font-semibold text-[var(--color-ink)]'
                        : 'text-sm font-medium text-[var(--color-ink-muted)]'
                    }
                  >
                    {t.label}
                  </div>
                  <div className="text-[11px] text-[var(--color-ink-muted)]">{t.hint}</div>
                </button>
              )
            })}
          </div>
        </div>
      </header>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <TabPane active={tab === 'templates'} className="overflow-y-auto pr-1">
          <WorkflowTemplatesPanel />
        </TabPane>
        {seenHistory ? (
          <TabPane active={tab === 'history'}>
            <WorkflowRunsHistoryPanel active={pageActive && tab === 'history'} />
          </TabPane>
        ) : null}
      </div>
    </div>
  )
}

import type { ReactNode } from 'react'
import { SidebarHeader, SidebarHistory } from '../components/SidebarSessionChrome'
import { type AppView, useUiStore } from '../stores/ui.store'

const NAV: { view: AppView; label: string }[] = [
  { view: 'settings', label: '设置' },
  { view: 'plugins', label: '工具' },
  { view: 'workflows', label: '工作流' },
  { view: 'chat', label: '聊天' },
]

export function AppLayout({ children }: { children: ReactNode }) {
  const view = useUiStore((s) => s.view)
  const setView = useUiStore((s) => s.setView)

  return (
    <div className="flex h-screen bg-[var(--color-surface)] text-[var(--color-ink)]">
      <aside className="flex w-60 flex-col border-r border-[var(--color-line)] bg-[var(--color-panel)] p-3">
        <SidebarHeader />
        <nav className="mb-2 min-h-0 flex-1 space-y-1 overflow-y-auto">
          {NAV.map((item) => (
            <button
              key={item.view}
              type="button"
              onClick={() => setView(item.view)}
              data-active={view === item.view}
              className="ui-nav-item"
            >
              {item.label}
            </button>
          ))}
        </nav>
        <SidebarHistory />
      </aside>
      <main className="relative min-h-0 flex-1 overflow-hidden bg-[linear-gradient(180deg,#f7efe6_0%,#fffaf5_32%)]">
        {children}
      </main>
    </div>
  )
}

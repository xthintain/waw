import type { ReactNode } from 'react'
import { SidebarHeader, SidebarHistory } from '../components/SidebarSessionChrome'
import { type AppView, useUiStore } from '../stores/ui.store'

const NAV: { view: AppView; label: string }[] = [
  { view: 'chat', label: '聊天' },
  { view: 'workflows', label: '工作流' },
  { view: 'plugins', label: '工具' },
  { view: 'settings', label: '设置' },
]

export function AppLayout({ children }: { children: ReactNode }) {
  const view = useUiStore((s) => s.view)
  const setView = useUiStore((s) => s.setView)

  return (
    <div className="shell-root">
      <aside className="shell-sidebar">
        <div className="shell-sidebar-pad">
          <SidebarHeader />
        </div>
        <nav className="shell-nav" aria-label="主导航">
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
        <div className="min-h-0 flex-1 overflow-hidden px-1.5 pb-2">
          <SidebarHistory />
        </div>
      </aside>
      <main className="shell-main">{children}</main>
    </div>
  )
}

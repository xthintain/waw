import type { ReactNode } from 'react'
import { pathForView } from '../lib/app-route'
import { SidebarHeader, SidebarHistory } from '../components/SidebarSessionChrome'
import { type AppView, useUiStore } from '../stores/ui.store'

const NAV: { view: AppView; label: string }[] = [
  { view: 'chat', label: '聊天' },
  { view: 'trees', label: '工程树' },
  { view: 'workflows', label: '工作流' },
  { view: 'plugins', label: '工具' },
  { view: 'settings', label: '设置' },
]

export function AppLayout({ children }: { children: ReactNode }) {
  const view = useUiStore((s) => s.view)
  const setView = useUiStore((s) => s.setView)
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed)
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)

  return (
    <div className="shell-root" data-sidebar-collapsed={sidebarCollapsed}>
      <aside className="shell-sidebar" aria-label="工作区侧栏">
        <button
          type="button"
          className="shell-sidebar-toggle"
          title={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
          aria-label={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
          onClick={toggleSidebar}
        >
          <svg
            viewBox="0 0 24 24"
            className={`h-4 w-4 transition-transform ${sidebarCollapsed ? 'rotate-180' : ''}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <div className="shell-sidebar-content">
          <div className="shell-sidebar-pad">
            <SidebarHeader />
          </div>
          <nav className="shell-nav" aria-label="主导航">
            {NAV.map((item) => (
              <a
                key={item.view}
                href={pathForView(item.view)}
                data-active={view === item.view}
                className="ui-nav-item"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                  e.preventDefault()
                  setView(item.view)
                }}
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="min-h-0 flex-1 overflow-hidden px-1.5 pb-2">
            <SidebarHistory />
          </div>
        </div>
      </aside>
      <main className="shell-main">{children}</main>
    </div>
  )
}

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
    <div className="flex h-screen bg-white text-gray-900">
      <aside className="flex w-60 flex-col border-r bg-gray-50 p-3">
        <SidebarHeader />
        <nav className="mb-2 min-h-0 flex-1 space-y-1 overflow-y-auto text-sm">
          {NAV.map((item) => (
            <button
              key={item.view}
              type="button"
              onClick={() => setView(item.view)}
              className={
                view === item.view
                  ? 'block w-full rounded bg-gray-200 px-2 py-1 text-left font-medium'
                  : 'block w-full rounded px-2 py-1 text-left text-gray-600 hover:bg-gray-100'
              }
            >
              {item.label}
            </button>
          ))}
        </nav>
        <SidebarHistory />
      </aside>
      <main className="flex-1 overflow-auto p-6">{children}</main>
    </div>
  )
}

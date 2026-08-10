import type { ReactNode } from 'react'

// 功能密集 dashboard 布局：左侧导航 + 右侧主区
export function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-screen bg-white text-gray-900">
      <aside className="flex w-56 flex-col border-r bg-gray-50 p-4">
        <h1 className="mb-4 text-lg font-bold">Agent 工作区</h1>
        <nav className="space-y-1 text-sm">
          <div className="rounded bg-gray-200 px-2 py-1">仪表盘</div>
          <div className="px-2 py-1 text-gray-500">Agents (TODO)</div>
          <div className="px-2 py-1 text-gray-500">会话 (TODO)</div>
          <div className="px-2 py-1 text-gray-500">工具 (TODO)</div>
        </nav>
      </aside>
      <main className="flex-1 overflow-auto p-6">{children}</main>
    </div>
  )
}

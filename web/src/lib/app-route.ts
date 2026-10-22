// CSR 视图路径：工程树等全屏页必须落在 URL 上，刷新/直开不必经过工作区侧栏。
export type AppView =
  'settings' | 'plugins' | 'workflows' | 'sessions' | 'trees' | 'treeChat' | 'chat'

const VIEW_PATH: Record<AppView, string> = {
  chat: '/',
  trees: '/trees',
  treeChat: '/trees/chat',
  workflows: '/workflows',
  plugins: '/plugins',
  settings: '/settings',
  sessions: '/sessions',
}

const PATH_VIEW: Record<string, AppView> = {
  '/': 'chat',
  '/trees': 'trees',
  '/trees/chat': 'treeChat',
  '/workflows': 'workflows',
  '/plugins': 'plugins',
  '/settings': 'settings',
  '/sessions': 'sessions',
}

export function pathForView(view: AppView): string {
  return VIEW_PATH[view]
}

export function viewFromPath(pathname: string): AppView {
  const raw = (pathname.split(/[?#]/)[0] ?? '/').replace(/\/+$/, '') || '/'
  return PATH_VIEW[raw] ?? 'chat'
}

export function syncViewToHistory(view: AppView, mode: 'push' | 'replace' = 'push'): void {
  if (typeof window === 'undefined') return
  const path = pathForView(view)
  const next = `${path}${window.location.search}${window.location.hash}`
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`
  if (current === next) return
  if (mode === 'replace') window.history.replaceState(null, '', next)
  else window.history.pushState(null, '', next)
}

// 应用根：未鉴权 → 登录页；已鉴权 → 工作区布局 + 聊天页。
import { AppLayout } from './layouts/AppLayout'
import { ChatPage } from './pages/ChatPage'
import { LoginPage } from './pages/LoginPage'
import { useAuthStore } from './stores/auth.store'

export function App() {
  const token = useAuthStore((s) => s.token)
  if (!token) {
    return <LoginPage />
  }
  return (
    <AppLayout>
      <ChatPage />
    </AppLayout>
  )
}

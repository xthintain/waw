// 根组件：raw mode 支持检查；独立 CLI 无登录，直接进 ChatView。
import { Text, useStdin } from 'ink'
import { COLOR } from '../theme.js'
import { ChatView } from './chat-view.js'

export function App() {
  const { isRawModeSupported } = useStdin()

  if (!isRawModeSupported) {
    return (
      <Text color={COLOR.err}>
        This terminal does not support raw mode. Use Windows Terminal + pwsh 7+ or another modern
        terminal.
      </Text>
    )
  }

  return <ChatView />
}

// 根组件：raw mode 支持检查；独立 CLI 无登录，直接进 ChatView。
import { Text, useStdin } from 'ink'
import { COLOR } from '../theme.js'
import { ChatView } from './chat-view.js'

export function App() {
  const { isRawModeSupported } = useStdin()

  if (!isRawModeSupported) {
    return (
      <Text color={COLOR.err}>
        当前终端不支持 raw mode，无法交互。请使用 Windows Terminal + pwsh 7+
        或其他现代终端直接运行。
      </Text>
    )
  }

  return <ChatView />
}

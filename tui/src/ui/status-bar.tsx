// 底部状态行：模型/会话/运行态/键位提示（一行，不参与滚动）。
// 独立 CLI 形态：无连接态/账号；stub 演示模式给黄牌警示。
import { Box, Text } from 'ink'
import { useChatStore } from '../state/chat-store.js'
import { COLOR, SYMBOL } from '../theme.js'

export function StatusBar() {
  const chat = useChatStore()
  return (
    <Box gap={2}>
      {chat.llmMeta ? (
        chat.llmMeta.stub ? (
          <Text color={COLOR.warn}>
            {SYMBOL.bullet} {chat.llmMeta.model}（stub 演示，未配置 apiKey）
          </Text>
        ) : (
          <Text color={COLOR.ok}>
            {SYMBOL.bullet} {chat.llmMeta.model}
          </Text>
        )
      ) : null}
      {chat.sessionTitle ? <Text dimColor>{chat.sessionTitle}</Text> : null}
      {chat.busy ? <Text color={COLOR.warn}>运行中 · Esc 中断</Text> : null}
      <Text dimColor>/help</Text>
    </Box>
  )
}

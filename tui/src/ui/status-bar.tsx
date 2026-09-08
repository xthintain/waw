// 底部状态行（钉固最后一行，恒 1 行）：模型/会话/运行态/键位提示按 segment 组装后整行 clip。
// selector 订阅（不随 token 流整店重渲）；spinner 帧动画只重绘本行（帧高恒定，无闪烁）。
// 独立 CLI 形态：无连接态/账号；stub 演示模式给黄牌警示。
import { useWindowSize } from 'ink'
import { useChatStore } from '../state/chat-store.js'
import { COLOR, SYMBOL } from '../theme.js'
import { useSpinnerFrame } from './spinner.js'
import { clipLine, type Line } from './viewport-lines.js'
import { LineView } from './line-view.js'

export function StatusBar() {
  const { columns } = useWindowSize()
  const llmMeta = useChatStore((s) => s.llmMeta)
  const sessionTitle = useChatStore((s) => s.sessionTitle)
  const busy = useChatStore((s) => s.busy)
  const frame = useSpinnerFrame()

  const line: Line = []
  if (llmMeta) {
    line.push({
      text: `${SYMBOL.bullet} ${llmMeta.model}${llmMeta.stub ? ' (stub demo, no apiKey)' : ''}`,
      color: llmMeta.stub ? COLOR.warn : COLOR.ok,
    })
  }
  if (sessionTitle) line.push({ text: `  ${sessionTitle}`, dim: true })
  if (busy) line.push({ text: `  ${frame} running · Esc to interrupt`, color: COLOR.warn })
  line.push({ text: '  /help', dim: true })
  return <LineView line={clipLine(line, columns)} />
}

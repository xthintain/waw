// 底部状态行（钉固最后一行，恒 1 行）：模型/会话/运行态/插件电平/槽位/工具计数/键位提示
// 按 segment 组装后整行 clip。selector 订阅（不随 token 流整树重渲）；spinner 帧动画只重绘本行
//（帧高恒定，无闪烁）。独立 CLI 形态：无连接态/账号；stub 演示模式给黄牌警示。
import { Box, useWindowSize } from 'ink'
import { useChatStore } from '../state/chat-store.js'
import { COLOR, SYMBOL } from '../theme.js'
import { useSpinnerFrame } from './spinner.js'
import { clipLine, lineWidth, type Line } from './viewport-lines.js'
import { LineView } from './line-view.js'

export function StatusBar() {
  const { columns } = useWindowSize()
  const llmMeta = useChatStore((s) => s.llmMeta)
  const sessionTitle = useChatStore((s) => s.sessionTitle)
  const busy = useChatStore((s) => s.busy)
  const pluginSummary = useChatStore((s) => s.pluginSummary)
  const frame = useSpinnerFrame()

  const left: Line = []
  if (llmMeta) {
    left.push({
      text: `${SYMBOL.bullet} ${llmMeta.model}${llmMeta.stub ? ' (stub demo, no apiKey)' : ''}`,
      color: llmMeta.stub ? COLOR.warn : COLOR.ok,
    })
  }
  if (sessionTitle) left.push({ text: `  ${sessionTitle}`, dim: true })
  if (busy) left.push({ text: `  ${frame} running · Esc to interrupt`, color: COLOR.warn })
  if (pluginSummary) {
    const { connected, idle, error } = pluginSummary
    // 三计数全显；全 0 不显示该段
    if (connected + idle + error > 0) {
      left.push({ text: '  plugins', dim: true })
      left.push({ text: ` ${SYMBOL.bullet}${connected}`, color: COLOR.ok })
      left.push({ text: ` ○${idle}`, color: COLOR.ghost })
      left.push({ text: ` ✗${error}`, color: error > 0 ? COLOR.err : COLOR.ghostFaint })
    }
    // 槽位：有占用显示；上限非有限（TUI 恒 ∞）时只示占用侧
    const showSlots =
      pluginSummary.loaded > 0 ||
      (Number.isFinite(pluginSummary.maxLoaded) && pluginSummary.maxLoaded > 0)
    if (showSlots) {
      const max = Number.isFinite(pluginSummary.maxLoaded) ? String(pluginSummary.maxLoaded) : '∞'
      left.push({ text: `  ${SYMBOL.slots} ${pluginSummary.loaded}/${max}`, color: COLOR.ghost })
    }
    left.push({ text: `  tools ${pluginSummary.toolCount}`, color: COLOR.ghost })
  }
  // 两栏（P-C 界面密度）：左段信息 ↔ 右段提示（/help）space-between；
  // 左段 clip 到 `columns - 右段宽 - 1`（总宽 ≤ columns 恒 1 行）；窄屏右段丢弃不折行。
  const right: Line = [{ text: '  /help', color: COLOR.ghostFaint, dim: true }]
  const col = columns ?? 80
  const rightW = lineWidth(right)
  const leftW = lineWidth(left)
  const showRight = col - leftW > 8
  const leftBudget = showRight ? Math.max(1, col - rightW - 1) : Math.max(1, col)
  return (
    <Box flexDirection="row" justifyContent="space-between">
      <LineView line={clipLine(left, leftBudget)} />
      {showRight ? <LineView line={right} /> : null}
    </Box>
  )
}

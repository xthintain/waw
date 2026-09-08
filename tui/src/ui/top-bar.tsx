// 顶栏（钉固第 1–2 行）：W · A · W 词标（运行中 A 点燃 accent）+ 右段 git 分支/领先与 ctx 计量。
// 全屏形态恒 2 行：右段整行 clip（不换行），规则线铺满列宽；宽度断点渐进显隐（chromeBreakpoint）。
// 数据源：chat-store——git/ctx 由 run-controller 在 bootstrap/run 结束刷新，绝不逐帧 spawn。
import { Box, Text, useWindowSize } from 'ink'
import { useChatStore } from '../state/chat-store.js'
import { COLOR, ctxLevel, formatCtx, SYMBOL } from '../theme.js'
import { chromeBreakpoint } from './layout.js'
import { clipLine, lineWidth, type Line } from './viewport-lines.js'
import { LineView } from './line-view.js'

const CTX_COLOR = [COLOR.ok, COLOR.warn, COLOR.err] as const

export function TopBar() {
  const { columns } = useWindowSize()
  const branch = useChatStore((s) => s.gitBranch)
  const ahead = useChatStore((s) => s.gitAhead)
  const ctx = useChatStore((s) => s.contextStats)
  const busy = useChatStore((s) => s.busy)
  const bp = chromeBreakpoint(columns)
  const showCtx = bp.ctx && ctx != null && (ctx.used > 0 || ctx.window != null)

  const left: Line = [
    { text: 'W', color: COLOR.ghost, bold: true },
    { text: ' · ', color: COLOR.ember },
    { text: 'A', color: busy ? COLOR.accent : COLOR.ghost, bold: true },
    { text: ' · ', color: COLOR.ember },
    { text: 'W', color: COLOR.ghost, bold: true },
  ]
  if (bp.subtitle) left.push({ text: ' web-agent cli', color: COLOR.ghostFaint })

  const right: Line = []
  if (branch) right.push({ text: branch, color: COLOR.ghost, bold: true })
  if (branch && bp.ahead && ahead > 0) right.push({ text: ` ↑${ahead}`, color: COLOR.ghostFaint })
  if (showCtx) {
    right.push({ text: ' ctx ', color: COLOR.ghostFaint })
    right.push({
      text: formatCtx(ctx!.used, ctx!.window),
      color: CTX_COLOR[ctxLevel(ctx!.used, ctx!.window)],
      bold: true,
    })
  }

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between">
        <LineView line={left} />
        {right.length ? <LineView line={clipLine(right, columns - lineWidth(left) - 1)} /> : null}
      </Box>
      <Text dimColor>{SYMBOL.hline.repeat(Math.max(columns, 2))}</Text>
    </Box>
  )
}

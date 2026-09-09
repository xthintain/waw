// 运行中工具行（钉固区，恒 1 行）：spinner 帧 + 工具名 + summary + elapsed + 插件源，整行 clip。
// 已完成工具块不再走组件（全屏形态由 viewport-lines.blockToSegments 降维渲染）。
import { useWindowSize } from 'ink'
import type { ToolBlock } from '../state/blocks.js'
import { COLOR, formatMs } from '../theme.js'
import { useSpinnerFrame } from './spinner.js'
import { clipLine, type Line } from './viewport-lines.js'
import { LineView } from './line-view.js'

/** 运行中工具行（完成即固化进视口） */
export function RunningToolRow({ block }: { block: ToolBlock }) {
  const { columns } = useWindowSize()
  // spinner 帧 80ms 重渲（useSpinnerFrame）——elapsed 借同一订阅惰性刷新，无需额外定时器
  const frame = useSpinnerFrame()
  const elapsedMs =
    block.elapsedMs ?? (block.status === 'running' ? Date.now() - block.startedAt : undefined)
  const line: Line = [{ text: `${frame} ` }, { text: block.tool, color: COLOR.tool, bold: true }]
  if (block.summary) line.push({ text: ` ${block.summary}`, dim: true })
  if (block.description) line.push({ text: ` (${block.description})`, dim: true })
  if (elapsedMs != null) line.push({ text: ` · ${formatMs(elapsedMs)}`, color: COLOR.tool })
  if (block.pluginName) line.push({ text: ` · ${block.pluginName}`, color: COLOR.ghostFaint })
  return <LineView line={clipLine(line, columns)} />
}

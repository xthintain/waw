// 运行中工具行（钉固区，恒 1 行）：spinner 帧 + 工具名 + summary + description，整行 clip。
// 已完成工具块不再走组件（全屏形态由 viewport-lines.blockToSegments 降维渲染）。
import { useWindowSize } from 'ink'
import type { ToolBlock } from '../state/blocks.js'
import { COLOR } from '../theme.js'
import { useSpinnerFrame } from './spinner.js'
import { clipLine, type Line } from './viewport-lines.js'
import { LineView } from './line-view.js'

/** 运行中工具行（完成即固化进视口） */
export function RunningToolRow({ block }: { block: ToolBlock }) {
  const { columns } = useWindowSize()
  const frame = useSpinnerFrame()
  const line: Line = [{ text: `${frame} ` }, { text: block.tool, color: COLOR.tool, bold: true }]
  if (block.summary) line.push({ text: ` ${block.summary}`, dim: true })
  if (block.description) line.push({ text: ` (${block.description})`, dim: true })
  return <LineView line={clipLine(line, columns)} />
}

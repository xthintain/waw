// 工具块渲染（grok-build 风格）：bullet 状态色 + 工具名 + summary + description + 折叠输出。
import { Box, Text } from 'ink'
import { toolDisplayOutput, type ToolBlock } from '../state/blocks.js'
import { COLOR, formatMs, SYMBOL } from '../theme.js'
import { Spinner } from './spinner.js'

const STATUS_LABEL = { running: '运行中', ok: '完成', error: '失败' } as const
const STATUS_COLOR = { running: COLOR.warn, ok: COLOR.ok, error: COLOR.err } as const

/** 已完成工具块（Static 滚动流内） */
export function ToolCallBlock({ block }: { block: ToolBlock }) {
  const output = toolDisplayOutput(block, block.expanded)
  return (
    <Box flexDirection="column">
      <Box>
        <Text color={STATUS_COLOR[block.status]}>{SYMBOL.bullet} </Text>
        <Text bold color={COLOR.tool}>
          {block.tool}
        </Text>
        {block.summary ? <Text dimColor> {block.summary}</Text> : null}
        <Text dimColor>
          {'  '}
          {STATUS_LABEL[block.status]}
          {block.elapsedMs != null ? ` · ${formatMs(block.elapsedMs)}` : ''}
        </Text>
      </Box>
      {block.description ? (
        <Text dimColor>
          {'  '}
          {SYMBOL.branch} {block.description}
        </Text>
      ) : null}
      {output
        ? output.split('\n').map((line, i) => (
            <Text
              key={i}
              dimColor={block.status !== 'error'}
              color={block.status === 'error' ? COLOR.err : undefined}
            >
              {'  '}
              {SYMBOL.branch} {line}
            </Text>
          ))
        : null}
    </Box>
  )
}

/** 运行中工具行（动态区，完成即移入 Static） */
export function RunningToolRow({ block }: { block: ToolBlock }) {
  return (
    <Box>
      <Spinner />
      <Text> </Text>
      <Text bold color={COLOR.tool}>
        {block.tool}
      </Text>
      {block.summary ? <Text dimColor> {block.summary}</Text> : null}
      {block.description ? <Text dimColor>（{block.description}）</Text> : null}
    </Box>
  )
}

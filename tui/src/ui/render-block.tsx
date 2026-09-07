// Block → 组件分发（Static 滚动流的一行项）；分割线渲染在块前（用户设定的工具间分割）。
import { Fragment } from 'react'
import { Text } from 'ink'
import type { Block } from '../state/blocks.js'
import { Separator } from './separator.js'
import { ToolCallBlock } from './tool-call-block.js'
import { COLOR, SYMBOL } from '../theme.js'

function BlockBody({ block }: { block: Block }) {
  switch (block.kind) {
    case 'user':
      return (
        <Text>
          <Text color={COLOR.accent}>{SYMBOL.user} </Text>
          {block.text}
        </Text>
      )
    case 'agent':
      return <Text>{block.text}</Text>
    case 'thinking':
      return (
        <Text dimColor color={COLOR.thinking}>
          ✻ {block.text}
        </Text>
      )
    case 'tool':
      return <ToolCallBlock block={block} />
    case 'hitl':
      return (
        <Text dimColor>
          ⚑ {block.hitlKind}：{block.prompt.split('\n')[0]}
          {block.answer ? <Text>（回答：{block.answer}）</Text> : null}
        </Text>
      )
    case 'system':
      return block.level === 'error' ? (
        <Text color={COLOR.err}>✗ {block.text}</Text>
      ) : (
        <Text dimColor>· {block.text}</Text>
      )
  }
}

export function BlockView({ block }: { block: Block }) {
  return (
    <Fragment>
      {block.separatorBefore ? <Separator /> : null}
      <BlockBody block={block} />
    </Fragment>
  )
}

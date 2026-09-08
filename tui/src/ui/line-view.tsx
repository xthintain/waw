// Line → Ink 渲染（视口行/钉固区行共用）。
// 空行渲染单空格：Ink 空 Text 布局高度塌缩会破坏满屏帧高恒等式。
import { memo } from 'react'
import { Text } from 'ink'
import type { Line } from './viewport-lines.js'

export const LineView = memo(function LineView({ line }: { line: Line }) {
  if (line.length === 0) return <Text> </Text>
  return (
    <Text>
      {line.map((s, i) => (
        <Text
          key={i}
          color={s.color}
          dimColor={s.dim}
          bold={s.bold}
          inverse={s.inverse}
          backgroundColor={s.bg}
        >
          {s.text}
        </Text>
      ))}
    </Text>
  )
})

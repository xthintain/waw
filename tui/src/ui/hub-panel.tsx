// 工具/插件 Hub 面板渲染（视口区覆盖层）：眉标行 + 条目区（buildHubRows 产出）+
// 底部键位提示行。样式全部走 theme.ts 现有 token；行数 == height（帧恒等式由 chat-view 保证）。
import { useMemo } from 'react'
import { Box, Text, useWindowSize } from 'ink'
import { useChatStore } from '../state/chat-store.js'
import { buildHubRows, hubRowIndexOf } from '../state/hub-panel.js'
import { COLOR } from '../theme.js'
import { LineView } from './line-view.js'
import { clipLine, type Line } from './viewport-lines.js'

export function HubPanel({ height }: { height: number }) {
  const { columns } = useWindowSize()
  const col = columns ?? 80
  const entries = useChatStore((s) => s.hubEntries)
  const selection = useChatStore((s) => s.hubSelection)
  const expanded = useChatStore((s) => s.hubExpandedDs)
  const mode = useChatStore((s) => s.hubMode)

  const rows = useMemo(
    () => buildHubRows(entries, selection, expanded, col),
    [entries, selection, expanded, col],
  )
  const selRow = useMemo(
    () => hubRowIndexOf(entries, selection, expanded),
    [entries, selection, expanded],
  )

  const plugins = entries.filter((e) => e.kind === 'plugin').length
  const tools = entries.filter((e) => e.kind === 'tool').length
  // 眉标 1 + 键位提示（browse 两行——80 列基准单行会被截断丢 [i]/[q]；表单模式一行）
  const listBudget = Math.max(0, height - 1 - (mode === 'browse' ? 2 : 1))
  const start =
    rows.length > listBudget
      ? Math.max(0, Math.min(selRow - Math.floor(listBudget / 2), rows.length - listBudget))
      : 0
  const shown = rows.slice(start, start + listBudget)
  const pad = Math.max(0, listBudget - shown.length)

  const header: Line = clipLine(
    [{ text: `tools · ${plugins} plugins · ${tools} tools`, color: COLOR.ghostFaint, dim: true }],
    col,
  )
  const footer: Line[] =
    mode === 'browse'
      ? [
          clipLine(
            [
              {
                text: '[j/k] move  [Enter] tools  [l] load  [u] uninstall  [r] reload  [c] configure',
                color: COLOR.ghostFaint,
                dim: true,
              },
            ],
            col,
          ),
          clipLine(
            [
              {
                text: '[d] disable  [e] enable  [i] import  [q] close',
                color: COLOR.ghostFaint,
                dim: true,
              },
            ],
            col,
          ),
        ]
      : [
          clipLine(
            mode === 'configure'
              ? [
                  {
                    text: 'Enter save · Esc cancel · format: description=… | env.KEY=v',
                    color: COLOR.ghostFaint,
                    dim: true,
                  },
                ]
              : [
                  {
                    text: 'Enter import · Esc cancel · paste {"mcpServers":{...}} JSON',
                    color: COLOR.ghostFaint,
                    dim: true,
                  },
                ],
            col,
          ),
        ]

  return (
    <Box flexDirection="column">
      <LineView line={header} />
      {shown.map((line, i) => (
        <LineView key={`h${i}`} line={line} />
      ))}
      {Array.from({ length: pad }, (_, i) => (
        <Text key={`hp${i}`}> </Text>
      ))}
      {footer.map((l, i) => (
        <LineView key={`f${i}`} line={l} />
      ))}
    </Box>
  )
}

// HITL 提示框（钉固区，行数由 frameLayout 记账）：审批类带边框高亮（Y/n 键），
// 提问/展示类走输入行回复。prompt 由 ChatView 预折行后传入——计数与渲染同源，帧不塌。
import { Box, useWindowSize } from 'ink'
import type { ActiveHitl } from '../state/blocks.js'
import { COLOR } from '../theme.js'
import { clipLine, type Line } from './viewport-lines.js'
import { LineView } from './line-view.js'

const KIND_LABEL: Record<ActiveHitl['kind'], string> = {
  prompt: 'Agent question',
  shell_approval: 'Shell command approval',
  workspace_switch: 'Workspace switch approval',
  plan_approval: 'Plan approval',
  present: 'Agent presentation',
}

/** approval=true 为 Y/n 键审批（shell/workspace/plan）；prompt/present 复用输入行 */
export function HitlPrompt({
  hitl,
  approval,
  promptLines,
}: {
  hitl: ActiveHitl
  approval: boolean
  /** 预折行 prompt（宽度 = 弹层内容宽 columns-4，ChatView 计数同源） */
  promptLines: Line[]
}) {
  const { columns } = useWindowSize()
  const tone = approval ? COLOR.warn : COLOR.accent
  const innerW = Math.max(2, columns - 4) // 边框 2 + padding 2
  const title: Line = [{ text: `⚑ ${KIND_LABEL[hitl.kind]}`, color: tone, bold: true }]
  const hint: Line = [
    {
      text: approval
        ? '[Y] approve    [n] deny    Esc interrupt'
        : 'Type your reply in the input line and press Enter; Esc interrupts',
      dim: true,
    },
  ]
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={tone}
      paddingLeft={1}
      paddingRight={1}
    >
      <LineView line={clipLine(title, innerW)} />
      {hitl.command ? (
        <LineView
          line={clipLine(
            [{ text: 'command: ' }, { text: hitl.command, color: tone, inverse: true }],
            innerW,
          )}
        />
      ) : null}
      {promptLines.map((l, i) => (
        <LineView key={i} line={l} />
      ))}
      <LineView line={clipLine(hint, innerW)} />
    </Box>
  )
}

// HITL 提示框（钉固区，行数由 frameLayout 记账）：审批类带边框高亮（Y/n/E 键），
// 提问/展示类走输入行回复。prompt 由 ChatView 预折行后传入——计数与渲染同源，帧不塌。
// 层次（用户设定，docs/tui-hub-ui.md 3.3）：标题 → 来源行(ghostFaint) → command(inverse)
// → 命中规则(ember，唯一暖强调) → prompt(warn 内容区) → 键位行(dim)。
import { Box, useWindowSize } from 'ink'
import { sourceLabel, type ActiveHitl } from '../state/blocks.js'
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

/** 键位行文本：shell_approval 才示 [E] deny+explain（E 仅该品类支持） */
export function hitlHint(hitl: ActiveHitl, approval: boolean): string {
  if (!approval) return 'Type your reply in the input line and press Enter; Esc interrupts'
  return hitl.kind === 'shell_approval'
    ? '[Y] approve    [n] deny    [E] deny+explain    Esc interrupt'
    : '[Y] approve    [n] deny    Esc interrupt'
}

/**
 * 审批卡内容行（纯逻辑，可测）：标题 → 来源行(sourceLabel) → command(inverse)
 * → rule 命中行(ember) → prompt（预折行） → 键位行(dim)。颜色与层次唯一来源。
 */
export function hitlCardLines(hitl: ActiveHitl, approval: boolean, promptLines: Line[]): Line[] {
  const tone = approval ? COLOR.warn : COLOR.accent
  const lines: Line[] = [[{ text: `⚑ ${KIND_LABEL[hitl.kind]}`, color: tone, bold: true }]]
  const source = sourceLabel(hitl.kind)
  if (source) lines.push([{ text: source, color: COLOR.ghostFaint }])
  if (hitl.command) {
    lines.push([{ text: 'command: ' }, { text: hitl.command, color: tone, inverse: true }])
  }
  if (hitl.matchedRule) {
    lines.push([{ text: `rule: blacklist · ${hitl.matchedRule}`, color: COLOR.ember }])
  }
  for (const l of promptLines) lines.push(l)
  lines.push([{ text: hitlHint(hitl, approval), dim: true }])
  return lines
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
  const lines = hitlCardLines(hitl, approval, promptLines)
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={tone}
      paddingLeft={1}
      paddingRight={1}
    >
      {lines.map((line, i) => (
        <LineView key={i} line={clipLine(line, innerW)} />
      ))}
    </Box>
  )
}

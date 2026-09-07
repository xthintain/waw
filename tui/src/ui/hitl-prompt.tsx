// HITL 提示框：审批类带边框高亮（Y/n 键），提问/展示类走输入行回复。
import { Box, Text } from 'ink'
import type { ActiveHitl } from '../state/blocks.js'
import { COLOR } from '../theme.js'

const KIND_LABEL: Record<ActiveHitl['kind'], string> = {
  prompt: 'Agent 提问',
  shell_approval: 'Shell 命令审批',
  workspace_switch: '工作区切换审批',
  plan_approval: 'Plan 操作审批',
  present: 'Agent 展示',
}

/** approval=true 为 Y/n 键审批（shell/workspace/plan）；prompt/present 复用输入行 */
export function HitlPrompt({ hitl, approval }: { hitl: ActiveHitl; approval: boolean }) {
  const tone = approval ? COLOR.warn : COLOR.accent
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={tone}
      paddingLeft={1}
      paddingRight={1}
    >
      <Text bold color={tone}>
        ⚑ {KIND_LABEL[hitl.kind]}
      </Text>
      {hitl.command ? (
        <Text>
          命令：<Text inverse>{hitl.command}</Text>
        </Text>
      ) : null}
      <Text>{hitl.prompt}</Text>
      <Text dimColor>
        {approval ? '[Y] 批准    [n] 拒绝    Esc 中断' : '在输入行回复后按 Enter 发送；Esc 中断'}
      </Text>
    </Box>
  )
}

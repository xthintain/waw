import { describe, expect, it } from 'vitest'
import { detectToolApproval } from '../src/agents/tool-approval-hitl'
import { SHELL_APPROVAL_REQUIRED } from '../src/business/settings/shell-policy'

describe('detectToolApproval（shell 审批按 payload 认，不按工具名）', () => {
  it('动态工具（模型起的名字）返回审批标记也走 HITL', () => {
    const approval = detectToolApproval('my_clean_build', 'call-1', {
      [SHELL_APPROVAL_REQUIRED]: true,
      command: 'rm --recursive build',
      matchedRule: 'builtin:recursive-remove',
      reason: 'command blocked by blacklist: builtin:recursive-remove',
    })
    expect(approval?.hitl.kind).toBe('shell_approval')
    expect(approval?.hitl.shell).toEqual({
      command: 'rm --recursive build',
      matchedRule: 'builtin:recursive-remove',
    })
    expect(approval?.retryCtx).toEqual({ bypassShellBlacklist: true })
  })

  it('普通工具结果不触发审批', () => {
    expect(detectToolApproval('my_clean_build', 'call-2', { stdout: 'ok' })).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { isBodyPhase, stepFromPhase, stepFromTool, THINKING_STEP_LABEL } from './run-steps'

describe('status-strip steps', () => {
  it('never shows prose phases', () => {
    expect(isBodyPhase('回复中')).toBe(true)
    expect(stepFromPhase('回复中')).toBeNull()
    expect(stepFromPhase('生成中')).toBeNull()
    expect(stepFromPhase('工具 · misc::echo')).toBeNull()
    expect(stepFromPhase('完成 · misc::echo')).toBeNull()
  })

  it('names the phases a run can be watched through', () => {
    expect(stepFromPhase('思考中')).toBe(THINKING_STEP_LABEL)
    expect(stepFromPhase('等待确认')).toBe('等待确认')
    expect(stepFromPhase('核对远端端口')).toBe('核对远端端口')
  })

  it('prefers the call’s intent over the registered tool label', () => {
    expect(stepFromTool('shell::exec', '核对远端端口')).toBe('核对远端端口')
    expect(stepFromTool('shell::exec', 'shell::exec')).toBe('执行命令')
    expect(stepFromTool('shell::exec', '  ')).toBe('执行命令')
    expect(stepFromTool('custom::thing', undefined)).toBe('custom::thing')
  })
})

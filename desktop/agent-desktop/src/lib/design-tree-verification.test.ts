import { describe, expect, it } from 'vitest'
import type { DesignIssue, DesignVerification } from '@waw/shared-types'
import { panelIssues, reverifiedCount, showsVerification } from './design-tree-verification'

function verification(
  status: DesignVerification['status'],
  issues: DesignIssue[],
): DesignVerification {
  return { status, at: '2026-01-01T00:00:00.000Z', revision: 1, checked: 0, issues }
}

describe('panelIssues', () => {
  it('drops the interruption note and keeps real issues', () => {
    const issues = [
      { code: 'interrupted' as const, message: '上次完整性验证在运行中被中断，没有结论' },
      { nodeId: 'n1', code: 'not_implemented' as const, message: '没有对应实现' },
      {
        nodeId: 'n2',
        code: 'tag_not_atomic' as const,
        message: '「C」不是原子计划：## 验收 有 2 条',
      },
    ]
    expect(panelIssues(verification('failed', issues))).toEqual([issues[1], issues[2]])
  })

  it('keeps integration_test_failed and insufficient_evidence visible', () => {
    const issues: DesignIssue[] = [
      {
        nodeId: '',
        code: 'integration_test_failed',
        message: '最近一次并行实现的集成测试未通过，请修复并重跑测试后再 verify',
      },
      {
        nodeId: 'n1',
        code: 'insufficient_evidence',
        message: '「登录」声称通过但未提供代码证据',
      },
    ]
    const v = verification('failed', issues)
    expect(panelIssues(v)).toEqual(issues)
    expect(showsVerification(v, panelIssues(v))).toBe(true)
  })

  it('has nothing to show without a verification', () => {
    expect(panelIssues(undefined)).toEqual([])
  })
})

describe('showsVerification', () => {
  it('stays quiet when the only issue is an interruption', () => {
    const v = verification('failed', [{ code: 'interrupted', message: '被中断' }])
    expect(showsVerification(v, panelIssues(v))).toBe(false)
  })

  it('shows a real failed verdict, a pass, and a running run', () => {
    const failed = verification('failed', [{ code: 'not_implemented', message: '缺实现' }])
    expect(showsVerification(failed, panelIssues(failed))).toBe(true)

    const passed = verification('passed', [])
    expect(showsVerification(passed, panelIssues(passed))).toBe(true)

    const running = verification('running', [])
    expect(showsVerification(running, panelIssues(running))).toBe(true)
  })
})

describe('reverifiedCount', () => {
  it('reports a subset scope', () => {
    const incremental = { ...verification('passed', []), checked: 5, scope: ['f2'] }
    expect(reverifiedCount(incremental)).toBe(1)
  })

  it('is quiet for a full run and for a fast-path re-stamp', () => {
    const full = { ...verification('passed', []), checked: 2, scope: ['f1', 'f2'] }
    expect(reverifiedCount(full)).toBeNull()
    const restamped = { ...verification('passed', []), checked: 2, scope: [] }
    expect(reverifiedCount(restamped)).toBeNull()
    expect(reverifiedCount(undefined)).toBeNull()
  })
})

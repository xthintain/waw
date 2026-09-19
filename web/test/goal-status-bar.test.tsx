import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { GoalStatusBar } from '../src/components/chat/GoalStatusBar'
import { syncGoalFromServer } from '../src/lib/slash/goal-store'

describe('GoalStatusBar', () => {
  it('按 sessionId 展示异常暂停并可恢复', () => {
    syncGoalFromServer('s-goal', {
      objective: '修好登录',
      status: 'interrupted',
      startedAt: 't',
      updatedAt: 't',
      tokensUsed: 0,
      timeUsedSeconds: 1,
      iterationCount: 2,
      pauseReason: 'interrupt',
    })
    render(
      <GoalStatusBar sessionId="s-goal" onResume={() => undefined} onConfirm={() => undefined} />,
    )
    expect(screen.getByTestId('goal-status-bar').textContent).toContain('异常暂停')
    expect(screen.getByTestId('goal-status-bar').textContent).toContain('修好登录')
    expect(screen.getByRole('button', { name: '恢复' })).toBeTruthy()
  })

  it('active 但 run 已停：显示异常暂停和恢复，不显示进行中', () => {
    syncGoalFromServer('s-stalled', {
      objective: '收口商城',
      status: 'active',
      startedAt: 't',
      updatedAt: 't',
      tokensUsed: 0,
      timeUsedSeconds: 1,
      iterationCount: 1,
    })
    render(
      <GoalStatusBar
        sessionId="s-stalled"
        onResume={() => undefined}
        onConfirm={() => undefined}
      />,
    )
    expect(screen.getByTestId('goal-status-bar').textContent).toContain('异常暂停')
    expect(screen.getByTestId('goal-status-bar').textContent).not.toContain('进行中')
    expect(screen.getByRole('button', { name: '恢复' })).toBeTruthy()
  })

  it('complete 不展示', () => {
    syncGoalFromServer('s-done', {
      objective: 'x',
      status: 'complete',
      startedAt: 't',
      updatedAt: 't',
      tokensUsed: 0,
      timeUsedSeconds: 0,
      iterationCount: 0,
    })
    const { container } = render(
      <GoalStatusBar sessionId="s-done" onResume={() => undefined} onConfirm={() => undefined} />,
    )
    expect(container.querySelector('[data-testid="goal-status-bar"]')).toBeNull()
  })
})

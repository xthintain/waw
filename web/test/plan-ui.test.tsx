import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlanApprovalModal } from '../src/components/chat/PlanApprovalModal'
import { PlanPanel } from '../src/components/chat/PlanPanel'
import { PlanSendConfirmModal } from '../src/components/chat/PlanSendConfirmModal'
import {
  PLAN_HITL_APPROVE,
  PLAN_HITL_DENY,
  PLAN_HITL_TIMEOUT_MS,
  type SessionPlan,
} from '@waw/shared-types'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const samplePlan: SessionPlan = {
  id: 'p1',
  sessionId: 's1',
  kind: 'feature',
  title: '加 Plan 面板',
  objective: '展示 must-do',
  status: 'active',
  planDir: '.waw/plans/p1',
  createdAt: 't',
  updatedAt: 't',
  todos: [
    {
      id: 't1',
      order: 1,
      title: '明确范围',
      mustComplete: true,
      status: 'in_progress',
      scaffoldStep: 'clarify-scope',
      detailAnchor: '1-明确范围',
    },
    {
      id: 't2',
      order: 2,
      title: '可选备注',
      mustComplete: false,
      status: 'pending',
      scaffoldStep: 'docs-sync',
      detailAnchor: '2-可选',
    },
  ],
}

describe('PlanPanel', () => {
  it('无 plan → 有 plan 不触发 hooks 数量变化', () => {
    const { rerender } = render(<PlanPanel plan={null} />)
    expect(screen.queryByText(/TODO 清单/)).toBeNull()
    expect(() => rerender(<PlanPanel plan={samplePlan} />)).not.toThrow()
    expect(screen.getByText(/TODO 清单 · 加 Plan 面板/)).toBeTruthy()
  })

  it('有序展示必须完成项与当前标签', () => {
    render(<PlanPanel plan={samplePlan} />)
    // 默认折叠态：标题为「TODO 清单」，进度一行可见
    expect(screen.getByText(/TODO 清单 · 加 Plan 面板/)).toBeTruthy()
    expect(screen.getByText(/进度 0\/1/)).toBeTruthy()
    // 旧计划没有 weight：按 standard 展示，与 TUI 的缺省一致。
    expect(screen.getByText(/feature\/standard/)).toBeTruthy()
    // 点击标题展开
    fireEvent.click(screen.getByText(/TODO 清单 · 加 Plan 面板/))
    expect(screen.getByText(/1\. 明确范围/)).toBeTruthy()
    expect(screen.getByText('当前')).toBeTruthy()
    expect(screen.queryByText(/可选备注/)).toBeNull()
  })

  it('编辑 / 删除回调', () => {
    const onPlanControl = vi.fn()
    render(<PlanPanel plan={samplePlan} onPlanControl={onPlanControl} />)
    fireEvent.click(screen.getByText(/TODO 清单 · 加 Plan 面板/))
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '改范围' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(onPlanControl).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'update_todo', todoId: 't1', todoTitle: '改范围' }),
    )
  })

  it('清除走 ConfirmDialog 而非 window.confirm', () => {
    const onPlanControl = vi.fn()
    const spy = vi.spyOn(window, 'confirm')
    render(<PlanPanel plan={samplePlan} onPlanControl={onPlanControl} />)
    fireEvent.click(screen.getByRole('button', { name: '清除' }))
    expect(spy).not.toHaveBeenCalled()
    expect(screen.getByText('清除 TODO 清单')).toBeTruthy()
    const clears = screen.getAllByRole('button', { name: '清除' })
    // 面板按钮 + 弹窗确认按钮
    fireEvent.click(clears[clears.length - 1]!)
    expect(onPlanControl).toHaveBeenCalledWith(expect.objectContaining({ action: 'clear' }))
    spy.mockRestore()
  })
})

describe('PlanSendConfirmModal', () => {
  it('继续 / 清除并发送', () => {
    const onContinue = vi.fn()
    const onClear = vi.fn()
    const onCancel = vi.fn()
    render(
      <PlanSendConfirmModal
        plan={samplePlan}
        onContinue={onContinue}
        onClearAndContinue={onClear}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByText(/确认 Plan TODO 状态/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '状态正确，继续发送' }))
    expect(onContinue).toHaveBeenCalled()
  })
})

describe('PlanApprovalModal', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('同意 / 拒绝', () => {
    const onRespond = vi.fn()
    render(
      <PlanApprovalModal
        pending={{
          callId: 'c1',
          prompt: '创建？',
          kind: 'plan_approval',
          plan: { action: 'create', title: 'T', timeoutMs: PLAN_HITL_TIMEOUT_MS },
        }}
        onRespond={onRespond}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '同意' }))
    expect(onRespond).toHaveBeenCalledWith(PLAN_HITL_APPROVE)

    onRespond.mockClear()
    cleanup()
    render(
      <PlanApprovalModal
        pending={{
          callId: 'c2',
          prompt: '创建？',
          kind: 'plan_approval',
          plan: { action: 'update_todo', timeoutMs: PLAN_HITL_TIMEOUT_MS },
        }}
        onRespond={onRespond}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    expect(onRespond).toHaveBeenCalledWith(PLAN_HITL_DENY)
  })

  it('超时自动同意', () => {
    const onRespond = vi.fn()
    render(
      <PlanApprovalModal
        pending={{
          callId: 'c3',
          prompt: '创建？',
          kind: 'plan_approval',
          plan: { action: 'create', timeoutMs: 30_000 },
        }}
        onRespond={onRespond}
      />,
    )
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(onRespond).toHaveBeenCalledWith(PLAN_HITL_APPROVE)
  })
})

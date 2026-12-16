// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TuiNotice } from '@waw/shared-types'
import { RetryCard } from './RetryCard'

vi.mock('../store', () => ({
  useDesktop: () => ({ dispatch: vi.fn(), regenerate: vi.fn() }),
}))

afterEach(() => {
  cleanup()
})

const AT = 1_700_000_000_000

function retryingNotice(): TuiNotice {
  return {
    key: 'retry:1',
    kind: 'llm-retry',
    severity: 'warn',
    title: '模型请求重试',
    data: { attempt: 1, maxAttempts: 5, delayMs: 3000, error: 'reset' },
    at: AT,
  }
}

describe('RetryCard', () => {
  it('switches from retrying to recovered on the same instance without violating hook order', () => {
    const { container, rerender } = render(<RetryCard notice={retryingNotice()} />)
    expect(container.textContent).toContain('第 1/5 次')

    rerender(
      <RetryCard
        notice={{
          key: 'retry:1',
          kind: 'llm-retry-recovered',
          severity: 'success',
          title: '模型请求已恢复',
          data: { attempt: 1, maxAttempts: 5, retries: 2, error: 'reset' },
          at: AT,
          final: true,
        }}
      />,
    )
    expect(container.textContent).toContain('已恢复 · 重试 2 次')
    const chip = container.querySelector('button.notice-chip')
    expect(chip).toBeTruthy()
    fireEvent.click(chip!)
    expect(container.querySelector('.notice-chip-detail')?.textContent).toContain('重试次数')
  })

  it('switches from retrying to failed on the same instance and expands details', () => {
    const { container, rerender } = render(<RetryCard notice={retryingNotice()} />)
    rerender(
      <RetryCard
        notice={{
          key: 'retry:1',
          kind: 'llm-retry-failed',
          severity: 'error',
          title: '模型请求失败',
          data: { attempt: 1, maxAttempts: 5, retries: 5, error: 'reset' },
          at: AT,
          final: true,
        }}
      />,
    )
    const card = container.querySelector('.retry-card')
    expect(card?.getAttribute('data-state')).toBe('failed')
    expect(container.textContent).toContain('重试后仍无法完成本次请求')
    expect(container.textContent).toContain('已重试 5 次')

    const toggle = container.querySelector('button.retry-card-toggle')
    expect(toggle).toBeTruthy()
    fireEvent.click(toggle!)
    expect(container.querySelector('.retry-card-detail')?.textContent).toContain('错误详情')
  })
})

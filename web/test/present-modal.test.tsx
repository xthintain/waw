import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { PresentPanel } from '../src/components/chat/PresentPanel'
import type { PendingHitl } from '@waw/shared-types'

vi.mock('../src/components/chat/PresentSandbox', () => ({
  PresentSandbox: ({ onSelectionChange }: { onSelectionChange: (ids: string[]) => void }) => (
    <button type="button" data-testid="present-item-b" onClick={() => onSelectionChange(['b'])}>
      pick b
    </button>
  ),
}))

vi.mock('../src/components/AuthImage', () => ({
  AuthImage: ({ alt, src }: { alt?: string; src?: string }) => (
    <img alt={alt} src={src} data-testid="present-auth-img" />
  ),
}))

describe('PresentPanel', () => {
  it('单选后提交 JSON，且不是 dialog 弹窗', () => {
    const onRespond = vi.fn()
    const pending: PendingHitl = {
      callId: 'c1',
      prompt: '选一张',
      kind: 'present',
      present: {
        mode: 'pick_one',
        allowSkip: true,
        layout: 'nine',
        items: [
          { id: 'a', kind: 'text', title: '方案 A', text: 'alpha' },
          { id: 'b', kind: 'mermaid', title: '方案 B', mermaid: 'graph TD; A-->B' },
        ],
      },
    }
    render(<PresentPanel pending={pending} onRespond={onRespond} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('region', { name: '选一张' })).toBeTruthy()
    fireEvent.click(screen.getByTestId('present-item-b'))
    fireEvent.click(screen.getByRole('button', { name: '确认选择' }))
    expect(onRespond).toHaveBeenCalledTimes(1)
    const raw = onRespond.mock.calls[0]?.[0]
    expect(typeof raw).toBe('string')
    const payload = JSON.parse(raw as string) as {
      action: string
      selected: string[]
      titles: string[]
    }
    expect(payload.action).toBe('select')
    expect(payload.selected).toEqual(['b'])
    expect(payload.titles).toEqual(['方案 B'])
  })

  it('补充说明随选择提交；都不选时也可只交反馈', () => {
    const onRespond = vi.fn()
    const pending: PendingHitl = {
      callId: 'c-comment',
      prompt: '选一张',
      kind: 'present',
      present: {
        mode: 'pick_one',
        allowSkip: false,
        layout: 'nine',
        items: [{ id: 'a', kind: 'text', title: '方案 A', text: 'alpha' }],
      },
    }
    render(<PresentPanel pending={pending} onRespond={onRespond} />)
    const box = screen.getByPlaceholderText(/都不合适/)
    fireEvent.change(box, { target: { value: '都不合适，要侧面图' } })
    fireEvent.click(screen.getByRole('button', { name: '提交反馈' }))
    const rejectPayload = JSON.parse(onRespond.mock.calls[0]?.[0] as string) as {
      action: string
      selected: string[]
      comment?: string
    }
    expect(rejectPayload.action).toBe('reject')
    expect(rejectPayload.selected).toEqual([])
    expect(rejectPayload.comment).toBe('都不合适，要侧面图')

    fireEvent.click(screen.getByRole('button', { name: /方案 A/ }))
    fireEvent.click(screen.getByRole('button', { name: '确认选择' }))
    const selectPayload = JSON.parse(onRespond.mock.calls[1]?.[0] as string) as {
      action: string
      selected: string[]
      comment?: string
    }
    expect(selectPayload.action).toBe('select')
    expect(selectPayload.selected).toEqual(['a'])
    expect(selectPayload.comment).toBe('都不合适，要侧面图')
  })

  it('文件项用主栏卡片而不是空白列表', () => {
    render(
      <PresentPanel
        pending={{
          callId: 'c3',
          prompt: '选文件',
          kind: 'present',
          present: {
            mode: 'pick_one',
            allowSkip: true,
            layout: 'grid',
            items: [
              {
                id: 'f1',
                kind: 'file',
                title: '说明',
                filename: 'readme.pdf',
                mime: 'application/pdf',
                size: 2048,
              },
            ],
          },
        }}
        onRespond={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: /readme\.pdf/i })).toBeTruthy()
    expect(screen.getByText('文件')).toBeTruthy()
    expect(screen.getByText('PDF')).toBeTruthy()
  })

  it('图片项用主页面 AuthImage，不走 dialog', () => {
    const pending: PendingHitl = {
      callId: 'c2',
      prompt: '看图',
      kind: 'present',
      present: {
        mode: 'pick_one',
        allowSkip: false,
        layout: 'nine',
        items: [
          {
            id: 'shot',
            kind: 'image',
            title: '截图',
            previewUrl: '/api/present/c2/shot',
            mime: 'image/png',
          },
        ],
      },
    }
    render(<PresentPanel pending={pending} onRespond={vi.fn()} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    const img = screen.getByTestId('present-auth-img')
    expect(img.getAttribute('src')).toBe('/api/present/c2/shot')
    expect(img.getAttribute('alt')).toBe('截图')
  })

  it('换 callId 清空上一轮选择', () => {
    const first: PendingHitl = {
      callId: 'c-a',
      prompt: '第一批',
      kind: 'present',
      present: {
        mode: 'pick_one',
        allowSkip: true,
        layout: 'nine',
        items: [{ id: 'a', kind: 'text', title: '方案A', text: 'alpha' }],
      },
    }
    const { rerender } = render(<PresentPanel pending={first} onRespond={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /方案A/ }))
    expect((screen.getByRole('button', { name: '确认选择' }) as HTMLButtonElement).disabled).toBe(
      false,
    )
    rerender(
      <PresentPanel
        pending={{
          ...first,
          callId: 'c-b',
          prompt: '第二批',
          present: {
            mode: 'pick_one',
            allowSkip: true,
            layout: 'nine',
            items: [{ id: 'x', kind: 'text', title: '方案X', text: 'x' }],
          },
        }}
        onRespond={vi.fn()}
      />,
    )
    expect((screen.getByRole('button', { name: '确认选择' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })
})

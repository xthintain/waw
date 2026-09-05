import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TreeChatMoreSheet } from '../src/components/engineering-tree/TreeChatMoreSheet'

vi.mock('../src/services/api', () => ({
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  pluginHubApi: { list: vi.fn(async () => []) },
  remoteTargetsApi: { list: vi.fn(async () => []), test: vi.fn() },
  sessionsApi: { updateMeta: vi.fn() },
  settingsApi: {
    get: vi.fn(async () => ({ workspaceRoot: '/tmp', shell: { whitelist: [], blacklist: [] } })),
  },
  llmHubApi: {
    listPresets: vi.fn(async () => []),
    snapshot: vi.fn(async () => ({ providers: [], models: [], activeModelId: null })),
  },
}))

describe('TreeChatMoreSheet', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('打开后短时间内点遮罩不会立刻关掉', () => {
    vi.useFakeTimers()
    const onClose = vi.fn()
    const { rerender } = render(
      <TreeChatMoreSheet
        open
        onClose={onClose}
        sessionId={null}
        runStatus={null}
        remoteTargetId={null}
        onRemoteBound={() => undefined}
        connected
        connError={null}
        onRetryConnection={() => undefined}
        onLogout={() => undefined}
      />,
    )
    expect(screen.getByRole('dialog', { name: '功能' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '会话' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText('提供商与模型')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '模型' }))
    expect(screen.getByText('提供商与模型')).toBeTruthy()
    expect(screen.getByRole('button', { name: '添加供应商' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '工具' }))
    expect(screen.getByText('工具与插件')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '添加供应商' })).toBeNull()
    expect(document.querySelector('.g-sheet')?.classList.contains('gemini-theme')).toBe(true)
    const backdrop = document.querySelector('.g-sheet__backdrop')
    expect(backdrop).toBeTruthy()
    fireEvent.pointerDown(backdrop!)
    expect(onClose).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(300)
    })
    rerender(
      <TreeChatMoreSheet
        open
        onClose={onClose}
        sessionId={null}
        runStatus={null}
        remoteTargetId={null}
        onRemoteBound={() => undefined}
        connected
        connError={null}
        onRetryConnection={() => undefined}
        onLogout={() => undefined}
      />,
    )
    fireEvent.pointerDown(document.querySelector('.g-sheet__backdrop')!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

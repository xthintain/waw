import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatCanvas } from '../src/components/chat/ChatCanvas'
import { useChatMessages } from '../src/stores/chat-messages.store'

afterEach(() => {
  useChatMessages.getState().reset()
})

describe('ChatCanvas 刷新', () => {
  it('最新助手回复结束后，刷新按钮在气泡下方', () => {
    useChatMessages.getState().replaceMessages([
      { id: 'u1', role: 'user', text: '你好', requestId: 'r1', streaming: false },
      { id: 'a1', role: 'assistant', text: '已结束的回复', requestId: 'r1', streaming: false },
    ])
    render(
      <ChatCanvas
        sessionLoading={false}
        onRegenerateLast={() => undefined}
        regenerateLabel="刷新"
        regenerateWhenIdle
        regenerateClassName="g-refresh"
      />,
    )
    const refresh = screen.getByRole('button', { name: '刷新' })
    const bubble = document.querySelector('.chat-bubble-assistant')
    expect(bubble).toBeTruthy()
    expect(refresh.compareDocumentPosition(bubble!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    expect(refresh.className).toContain('g-refresh')
  })

  it('流式中不显示刷新', () => {
    useChatMessages.getState().replaceMessages([
      { id: 'u1', role: 'user', text: '你好', requestId: 'r1', streaming: false },
      { id: 'a1', role: 'assistant', text: '半截', requestId: 'r1', streaming: true },
    ])
    render(
      <ChatCanvas
        sessionLoading={false}
        onRegenerateLast={vi.fn()}
        regenerateLabel="刷新"
        regenerateWhenIdle
      />,
    )
    expect(screen.queryByRole('button', { name: '刷新' })).toBeNull()
  })
})

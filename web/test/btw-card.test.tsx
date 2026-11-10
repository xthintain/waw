// `/btw` 旁路提问：渲染成旁路卡，而不是右侧用户气泡。
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ChatCanvas } from '../src/components/chat/ChatCanvas'
import { useChatMessages } from '../src/stores/chat-messages.store'

afterEach(() => {
  useChatMessages.getState().reset()
})

describe('ChatCanvas /btw 旁路卡', () => {
  it('显示命令一行与问题原文，不再使用普通用户气泡', () => {
    useChatMessages.getState().replaceMessages([
      {
        id: 'u1',
        role: 'user',
        text: '/btw 这里为什么用队列？',
        requestId: null,
        streaming: false,
      },
      {
        id: 'a1',
        role: 'assistant',
        text: '为了串行化写操作。',
        requestId: 'r1',
        streaming: false,
      },
    ])
    render(<ChatCanvas sessionLoading={false} />)

    const card = document.querySelector('.chat-btw-card')
    expect(card).toBeTruthy()
    expect(screen.getByText('/btw')).toBeTruthy()
    expect(screen.getByText('这里为什么用队列？')).toBeTruthy()
    expect(document.querySelector('.chat-bubble-user')).toBeNull()
  })

  it('普通用户消息仍是用户气泡', () => {
    useChatMessages
      .getState()
      .replaceMessages([
        { id: 'u1', role: 'user', text: '普通问题', requestId: null, streaming: false },
      ])
    render(<ChatCanvas sessionLoading={false} />)

    expect(document.querySelector('.chat-btw-card')).toBeNull()
    expect(document.querySelector('.chat-bubble-user')).toBeTruthy()
    expect(screen.queryByText('/btw')).toBeNull()
  })
})

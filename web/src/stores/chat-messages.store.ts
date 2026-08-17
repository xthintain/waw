// 会话消息 store：把对话 messages 从 ChatPage 顶层 state 移出，
// 使 token 流式更新只重渲染「消息画布」子组件，不再连带 ChatPage 其它 UI（工具栏/输入框/模型UI）重渲染。
import { create } from 'zustand'
import type { Dispatch, SetStateAction } from 'react'
import type { ChatUiMessage } from '../lib/chat-stream-dispatch'

function resolve(prev: ChatUiMessage[], action: SetStateAction<ChatUiMessage[]>): ChatUiMessage[] {
  return typeof action === 'function'
    ? (action as (p: ChatUiMessage[]) => ChatUiMessage[])(prev)
    : action
}

interface ChatMessagesState {
  messages: ChatUiMessage[]
  hasMoreOlder: boolean
  historyLoading: boolean
  totalCount: number | null
  /** 与 React setState 语义一致的函数式更新 */
  setMessages: Dispatch<SetStateAction<ChatUiMessage[]>>
  /** 非函数式整体替换 */
  replaceMessages: (list: ChatUiMessage[]) => void
  prependMessages: (list: ChatUiMessage[]) => void
  setHistoryMeta: (meta: {
    hasMoreOlder?: boolean
    historyLoading?: boolean
    totalCount?: number | null
  }) => void
  reset: () => void
}

export const useChatMessages = create<ChatMessagesState>((set) => ({
  messages: [],
  hasMoreOlder: false,
  historyLoading: false,
  totalCount: null,
  setMessages: (action) => set((s) => ({ messages: resolve(s.messages, action) })),
  replaceMessages: (list) => set({ messages: list }),
  prependMessages: (list) =>
    set((s) => {
      if (list.length === 0) return s
      const seen = new Set(s.messages.map((m) => m.id))
      const fresh = list.filter((m) => !seen.has(m.id))
      if (fresh.length === 0) return s
      return { messages: [...fresh, ...s.messages] }
    }),
  setHistoryMeta: (meta) =>
    set((s) => ({
      hasMoreOlder: meta.hasMoreOlder ?? s.hasMoreOlder,
      historyLoading: meta.historyLoading ?? s.historyLoading,
      totalCount: meta.totalCount !== undefined ? meta.totalCount : s.totalCount,
    })),
  reset: () => set({ messages: [], hasMoreOlder: false, historyLoading: false, totalCount: null }),
}))

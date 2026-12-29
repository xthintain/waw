// 桌面壳动作面按域拆分后的共享运行时：所有 action 组共用同一份 deps 与通知辅助。
import type { LocalNoticeInput } from './local-notice'
import type { MessageAttachment, Step } from '../types'
import type { DesktopApiDeps } from './api'

export interface ApiNoticeHelpers {
  appendLocalNotice: (sessionId: string, input: LocalNoticeInput) => void
  replyLocal: (sessionId: string, userText: string, message: string) => void
  replyNotice: (sessionId: string, userText: string, input: LocalNoticeInput) => void
}

export interface ApiRunActions {
  startDemo: (sessionId: string, steps: Step[]) => void
  bindWorkspace: (
    liveId: string,
    sourceId: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>
  startTui: (
    sessionId: string,
    text: string,
    attachments?: MessageAttachment[],
    display?: string,
  ) => void
  startAsideTurn: (sessionId: string, prompt: string, echo: string, title: string) => void
  regenerate: () => void
  editAndResend: (messageId: string, text: string) => void
  attachFile: (file: File) => Promise<{ ok: boolean; message?: string }>
  detachAttachment: (id: string) => void
  prefetchOlder: (sessionId: string, pages?: number) => void
  queue: (text?: string) => void
  sendParallel: (text?: string) => Promise<{ ok: boolean; message?: string }>
  startHostTurn: (sessionId: string, prompt: string, display: string) => void
}

/** Everything the handlers close over; refs stay by reference so writes are shared. */
export type ApiRuntime = DesktopApiDeps & ApiNoticeHelpers & ApiRunActions

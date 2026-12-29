// 桌面壳的对外动作面：把 provider 的 state/refs 绑成一套可调用 API。
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { ResolvedCommand } from '../command/registry'
import { localNotice } from '../lib/notice-state'
import type { LocalNoticeInput } from './local-notice'
import type { RegisteredBackground } from '../plugin/registry'
import type { DesktopPlugin } from '../plugin/types'
import type { AppState, Mode, Project, Session } from '../types'
import type { Action } from './actions'
import { createRunActions } from './api-runs'
import { createSend } from './api-send'
import type { ApiNoticeHelpers, ApiRuntime, ApiRunActions } from './api-shared'

export type DesktopApi = {
  state: AppState
  dispatch: Dispatch<Action>
  setMode: (mode: Mode) => void
  send: (text?: string) => void
  /**
   * Start a turn the host asked for rather than the person (the prompt behind a
   * goal capsule's 恢复/同意并开始). Sent through the ordinary `/run` path so the
   * conversation owns the requestId — a run started inside the host itself has
   * no local claim, and its blocks reach the transcript a second time.
   */
  startHostTurn: (sessionId: string, prompt: string, display: string) => void
  /** Hold this text until the current run ends (host action queue). */
  queue: (text?: string) => void
  /** Run this text as a parallel child of the active conversation. */
  sendParallel: (text?: string) => Promise<{ ok: boolean; message?: string }>
  cancel: (sessionId?: string) => void
  /** Re-run the last user turn (web's "重新生成这一轮"). */
  regenerate: () => void
  /** Edit a user bubble when paused and re-run from the edited text. */
  editAndResend: (messageId: string, text: string) => void
  /** Warm the pages before the transcript's current start (default: 3). */
  prefetchOlder: (sessionId: string, pages?: number) => void
  loadingOlder: boolean
  /** Stage one file for the active conversation; uploads to the host first. */
  attachFile: (file: File) => Promise<{ ok: boolean; message?: string }>
  detachAttachment: (id: string) => void
  session: Session
  project: Project | undefined
  commands: ResolvedCommand[]
  plugins: DesktopPlugin[]
  images: RegisteredBackground[]
}

/** Everything the handlers close over; refs stay by reference so writes are shared. */
export interface DesktopApiDeps {
  state: AppState
  dispatch: Dispatch<Action>
  session: Session
  project: Project | undefined
  commands: ResolvedCommand[]
  plugins: DesktopPlugin[]
  images: RegisteredBackground[]
  cancel: (sessionId?: string) => void
  olderBusySession: string | null
  setOlderBusySession: Dispatch<SetStateAction<string | null>>
  stateRef: MutableRefObject<AppState>
  activeSessionRef: MutableRefObject<string>
  bodyLoadAbortRef: MutableRefObject<AbortController | null>
  pendingBySessionRef: MutableRefObject<Map<string, { id: string; name: string }[]>>
  prefetchRef: MutableRefObject<Map<string, true>>
  tuiLiveRef: MutableRefObject<boolean>
  abortRef: MutableRefObject<AbortController | null>
}

export function createDesktopApi(deps: DesktopApiDeps): DesktopApi {
  const { state, dispatch, session, project, commands, plugins, images, cancel, olderBusySession } =
    deps

  const appendLocalNotice = (sessionId: string, input: LocalNoticeInput) => {
    dispatch({ type: 'notice-upsert', sessionId, notice: localNotice(input) })
  }

  const replyLocal = (sessionId: string, userText: string, message: string) => {
    dispatch({ type: 'draft', sessionId, draft: '' })
    dispatch({ type: 'user', sessionId, id: crypto.randomUUID(), text: userText })
    dispatch({ type: 'assistant', sessionId, id: crypto.randomUUID() })
    dispatch({ type: 'assistant-text', sessionId, text: message })
  }

  const replyNotice = (sessionId: string, userText: string, input: LocalNoticeInput) => {
    dispatch({ type: 'draft', sessionId, draft: '' })
    dispatch({ type: 'user', sessionId, id: crypto.randomUUID(), text: userText })
    appendLocalNotice(sessionId, { ...input, kind: input.kind ?? 'local' })
  }

  const notices: ApiNoticeHelpers = { appendLocalNotice, replyLocal, replyNotice }
  const actions: ApiRunActions = createRunActions(deps, notices)
  const runtime: ApiRuntime = { ...deps, ...notices, ...actions }
  const send = createSend(runtime)

  return {
    state,
    dispatch,
    setMode: (mode) => dispatch({ type: 'mode', mode }),
    cancel,
    regenerate: actions.regenerate,
    editAndResend: actions.editAndResend,
    attachFile: actions.attachFile,
    detachAttachment: actions.detachAttachment,
    prefetchOlder: actions.prefetchOlder,
    loadingOlder: olderBusySession === session.id,
    send,
    startHostTurn: actions.startHostTurn,
    queue: actions.queue,
    sendParallel: actions.sendParallel,
    session,
    project,
    commands,
    plugins,
    images,
  }
}

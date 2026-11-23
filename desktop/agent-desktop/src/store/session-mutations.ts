// reducer 的纯会话变更：定位/更新、补全示例数据、错误与中断注记。
import { emptySession, makeProject } from '../fixtures'
import { appendText } from '../lib/message-segments'
import type { AppState, Session } from '../types'

export function updateSession(
  state: AppState,
  sessionId: string,
  update: (session: Session) => Session,
): AppState {
  return {
    ...state,
    sessions: state.sessions.map((session) =>
      session.id === sessionId ? update(session) : session,
    ),
  }
}

export function touchSession(session: Session, at = Date.now()): Session {
  return { ...session, updatedAt: at }
}

export function pickActiveSessionId(
  sessions: Session[],
  preferredProjectId?: string,
  fallbackId?: string,
): string {
  if (fallbackId && sessions.some((session) => session.id === fallbackId)) return fallbackId
  const sameProject = preferredProjectId
    ? sessions.find((session) => session.projectId === preferredProjectId && !session.archived)
    : undefined
  if (sameProject) return sameProject.id
  const live = sessions.find((session) => !session.archived)
  return live?.id ?? sessions[0]?.id ?? ''
}

export function ensureSessions(state: AppState): AppState {
  if (state.sessions.length > 0 && state.projects.length > 0) {
    const active =
      state.sessions.find((session) => session.id === state.activeSessionId) ?? state.sessions[0]
    return { ...state, activeSessionId: active.id }
  }
  const project =
    state.projects[0] ??
    makeProject({ id: 'demo', name: '示例项目', kind: 'local', location: '/tmp/demo' })
  const session = emptySession(project.id)
  return {
    ...state,
    projects: state.projects.length > 0 ? state.projects : [project],
    sessions: [session],
    activeSessionId: session.id,
  }
}

export function patchAssistant(
  session: Session,
  update: (message: Session['messages'][number]) => Session['messages'][number],
): Session {
  const messages = [...session.messages]
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role === 'assistant') {
      messages[i] = update(message)
      return { ...session, messages }
    }
  }
  return session
}

/**
 * Patch the newest assistant message, OPENING one when the transcript ends on
 * the user's turn.
 *
 * A client that joined late (a desktop restart) loads a checkpoint that stops
 * at the user block; the next thing it hears may be a tool finishing, with no
 * bubble for the card to land in. `patchAssistant` drops that card on the
 * floor — which is why an answered question reappeared after a reload and not
 * before it.
 */
export function ensureAssistant(
  session: Session,
  update: (message: Session['messages'][number]) => Session['messages'][number],
): Session {
  // The LAST message, not "any assistant": a transcript ending on the user's
  // turn must get a NEW bubble. Appending to an earlier turn's assistant would
  // file this turn's tool card and answer under the previous question.
  if (session.messages[session.messages.length - 1]?.role === 'assistant') {
    return patchAssistant(session, update)
  }
  return {
    ...session,
    messages: [
      ...session.messages,
      update({
        id: crypto.randomUUID(),
        role: 'assistant',
        text: '',
        tools: [],
        thinking: [],
        segments: [],
      }),
    ],
  }
}

/**
 * Web's `**[错误]** message` line.
 *
 * The TUI kernel already streams `run failed · …` as a text block, and the host
 * follows it with the `error` event carrying the same message. Appending again
 * would print the failure twice; the substring check keeps the web formatting
 * for hosts that send only the event, and stays silent when the block won.
 */
export function appendErrorNote(state: AppState, sessionId: string, message: string): AppState {
  const text = message.trim()
  if (!text) return state
  return updateSession(state, sessionId, (session) =>
    patchAssistant(session, (assistant) =>
      assistant.text.includes(text) ? assistant : appendText(assistant, `\n\n**[错误]** ${text}`),
    ),
  )
}

/**
 * Web's `*[已中断 · reason]*` marker.
 *
 * An abort has already streamed `run interrupted` from the kernel; the reason
 * is the only new fact, so the note is skipped when the transcript says it was
 * interrupted at all.
 */
export function appendInterruptNote(state: AppState, sessionId: string, reason: string): AppState {
  return updateSession(state, sessionId, (session) =>
    patchAssistant(session, (assistant) =>
      /已中断|run interrupted/.test(assistant.text)
        ? assistant
        : appendText(assistant, `\n\n*[已中断 · ${reason}]*`),
    ),
  )
}

export function finishThinking(session: Session): Session {
  return patchAssistant(session, (message) => {
    const thinking = message.thinking ?? []
    if (thinking.length === 0) return message
    const last = thinking[thinking.length - 1]
    if (!last || last.status !== 'streaming') return message
    const next = [...thinking]
    next[next.length - 1] = { ...last, status: 'done', finishedAt: Date.now() }
    return { ...message, thinking: next }
  })
}

// reducer 的纯会话变更：定位/更新、补全示例数据、错误与中断注记。
import { emptySession, makeProject } from '../fixtures'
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

export function hasRunningTool(session: Session): boolean {
  return session.messages.some((message) => message.tools.some((tool) => tool.status === 'running'))
}

/**
 * Settle every still-running tool card, open thinking span and slot flag on a
 * conversation whose turn is confirmed over (run finished, host lost/restarted,
 * or backend sync reported idle). Keeps the card as evidence instead of leaving
 * a permanent `Running` badge.
 */
export function settleRunningTools(session: Session, reason: string): Session {
  const settledThinking = finishThinking(session)
  const hasRunning = hasRunningTool(settledThinking)
  const slotRunning = Boolean(settledThinking.slot?.running)
  if (!hasRunning && !slotRunning) return settledThinking
  return {
    ...settledThinking,
    slot: settledThinking.slot ? { ...settledThinking.slot, running: false } : settledThinking.slot,
    messages: hasRunning
      ? settledThinking.messages.map((message) =>
          message.tools.some((tool) => tool.status === 'running')
            ? {
                ...message,
                tools: message.tools.map((tool) =>
                  tool.status === 'running'
                    ? {
                        ...tool,
                        status: 'error' as const,
                        result: tool.result || reason,
                      }
                    : tool,
                ),
              }
            : message,
        )
      : settledThinking.messages,
  }
}

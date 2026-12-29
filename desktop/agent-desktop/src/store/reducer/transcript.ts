// reducer 分族 —— 会话正文：消息/思考/附件/历史分页与重载。
import type { AppState, HistoryCursor } from '../../types'
import type { Action } from '../actions'
import {
  ensureAssistant,
  finishThinking,
  patchAssistant,
  touchSession,
  updateSession,
} from '../session-mutations'
import { estimateTokens } from '../../lib/token-estimate'
import { mergeChanges } from '../../lib/file-edits'
import { compactionFromBlock } from '../../lib/compaction-card'
import {
  appendCompaction,
  appendNotice,
  appendText,
  setChangesMarker,
  setText,
  stripCompactNotes,
} from '../../lib/message-segments'
import { noteStreamOutput } from '../usage'
import { sessionOwnsRun } from '../state'
import { withHistorySurfaces, withPrependedSurfaces } from '../surfaces'

type TranscriptAction = Extract<
  Action,
  {
    type:
      | 'notice-upsert'
      | 'clear-transcript'
      | 'reload-session'
      | 'user'
      | 'user-notice'
      | 'attach'
      | 'detach'
      | 'attachments-clear'
      | 'retry-start'
      | 'edit-user-message'
      | 'assistant'
      | 'assistant-text'
      | 'assistant-text-append'
      | 'assistant-stream-commit'
      | 'assistant-compact-note'
      | 'file-edits'
      | 'thinking-append'
      | 'thinking-finish'
      | 'replace-messages'
      | 'history-page'
  }
>

export function reduceTranscript(state: AppState, action: TranscriptAction): AppState {
  switch (action.type) {
    case 'notice-upsert':
      return updateSession(state, action.sessionId, (session) =>
        ensureAssistant(finishThinking(session), (message) => appendNotice(message, action.notice)),
      )
    case 'clear-transcript': {
      const historyBySession = { ...state.historyBySession }
      delete historyBySession[action.sessionId]
      // `/clear` clears the viewport; the status trail described it.
      const runTrailBySession = { ...state.runTrailBySession }
      delete runTrailBySession[action.sessionId]
      let lastRunMetaBySession = state.lastRunMetaBySession
      if (lastRunMetaBySession && action.sessionId in lastRunMetaBySession) {
        lastRunMetaBySession = { ...lastRunMetaBySession }
        delete lastRunMetaBySession[action.sessionId]
      }
      return {
        ...updateSession(state, action.sessionId, (session) => ({
          ...session,
          messages: [],
          slot: null,
          streamText: '',
          streamFading: false,
          readySurfaces: [],
          activeSurface: null,
          surfacePinned: false,
          bodyLoaded: true,
        })),
        historyBySession,
        runTrailBySession,
        lastRunMetaBySession,
      }
    }
    case 'reload-session':
      // Keep the messages on screen until the new body lands; only the flag
      // changes, which is what wakes the provider's body loader.
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        bodyLoaded: false,
      }))
    case 'user':
      return updateSession(state, action.sessionId, (session) =>
        touchSession({
          ...session,
          bodyLoaded: true,
          title:
            session.messages.length === 0
              ? action.text.slice(0, 24) || session.title
              : session.title,
          messages: [
            ...session.messages,
            {
              id: action.id,
              role: 'user',
              text: action.text,
              tools: [],
              thinking: [],
              ...(action.attachments?.length ? { attachments: action.attachments } : {}),
            },
          ],
        }),
      )
    case 'user-notice':
      // Same transcript slot as a typed message (the model read it in one), but
      // never the title: a task settling must not rename the conversation.
      return updateSession(state, action.sessionId, (session) =>
        touchSession({
          ...session,
          bodyLoaded: true,
          messages: [
            ...session.messages,
            { id: action.id, role: 'user', text: action.text, tools: [], thinking: [] },
          ],
        }),
      )
    case 'attach': {
      const list = state.attachmentsBySession[action.sessionId] ?? []
      // Content-addressed on the host: the same bytes are one attachment.
      if (list.some((item) => item.id === action.attachment.id)) return state
      return {
        ...state,
        attachmentsBySession: {
          ...state.attachmentsBySession,
          [action.sessionId]: [...list, action.attachment],
        },
      }
    }
    case 'detach': {
      const list = state.attachmentsBySession[action.sessionId]
      if (!list) return state
      return {
        ...state,
        attachmentsBySession: {
          ...state.attachmentsBySession,
          [action.sessionId]: list.filter((item) => item.id !== action.id),
        },
      }
    }
    case 'attachments-clear': {
      if (!state.attachmentsBySession[action.sessionId]) return state
      const next = { ...state.attachmentsBySession }
      delete next[action.sessionId]
      return { ...state, attachmentsBySession: next }
    }
    case 'retry-start':
      return updateSession(state, action.sessionId, (session) => {
        // Web's regenerate: keep the last user turn, drop everything the model
        // said after it (tool cards included) and start a fresh answer.
        let lastUser = -1
        for (let i = session.messages.length - 1; i >= 0; i -= 1) {
          if (session.messages[i]?.role === 'user') {
            lastUser = i
            break
          }
        }
        if (lastUser < 0) return session
        return {
          ...session,
          bodyLoaded: true,
          messages: [
            ...session.messages.slice(0, lastUser + 1),
            { id: action.id, role: 'assistant', text: '', tools: [], thinking: [], segments: [] },
          ],
        }
      })
    case 'edit-user-message': {
      const targetSession = state.sessions.find((session) => session.id === action.sessionId)
      const idx =
        targetSession?.messages.findIndex(
          (message) => message.id === action.messageId && message.role === 'user',
        ) ?? -1
      if (!targetSession || idx < 0) return state
      let lastRunMetaBySession = state.lastRunMetaBySession
      if (lastRunMetaBySession && action.sessionId in lastRunMetaBySession) {
        lastRunMetaBySession = { ...lastRunMetaBySession }
        delete lastRunMetaBySession[action.sessionId]
      }
      return {
        ...updateSession(state, action.sessionId, (session) => {
          const original = session.messages[idx]!
          const keptAttachments = original.attachments?.filter((item) => item.id.length > 0)
          const { attachments: _dropped, ...withoutAttachments } = original
          const updated = {
            ...withoutAttachments,
            text: action.text,
            ...(keptAttachments?.length ? { attachments: keptAttachments } : {}),
          }
          return touchSession({
            ...session,
            bodyLoaded: true,
            messages: [...session.messages.slice(0, idx), updated],
          })
        }),
        lastRunMetaBySession,
      }
    }
    case 'assistant':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        bodyLoaded: true,
        messages: [
          ...session.messages,
          { id: action.id, role: 'assistant', text: '', tools: [], thinking: [], segments: [] },
        ],
      }))
    case 'assistant-text': {
      const target = state.sessions.find((item) => item.id === action.sessionId)
      const prevText =
        [...(target?.messages ?? [])].reverse().find((message) => message.role === 'assistant')
          ?.text ?? ''
      const delta = Math.max(0, action.text.length - prevText.length)
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) =>
          patchAssistant(session, (message) => setText(message, action.text)),
        ),
        action.sessionId,
        delta,
        // The CUMULATIVE text is on hand, so charge only what this replacement
        // added rather than re-measuring the whole answer.
        { tokens: Math.max(0, estimateTokens(action.text) - estimateTokens(prevText)) },
      )
    }
    case 'assistant-text-append':
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) =>
          ensureAssistant(finishThinking(session), (message) => appendText(message, action.text)),
        ),
        action.sessionId,
        action.text.length,
        { tokens: estimateTokens(action.text) },
      )
    case 'assistant-stream-commit':
      // Streaming deltas accumulate in the stream store and land here as one
      // commit per boundary (tool card / meta / run end) — the reducer no
      // longer changes identity for every coalesced delta frame.
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) =>
          ensureAssistant(session, (message) => {
            const withThinking = action.thinking.length
              ? { ...message, thinking: [...(message.thinking ?? []), ...action.thinking] }
              : message
            return appendText(withThinking, action.text)
          }),
        ),
        action.sessionId,
        action.chars,
        // Both halves come with the buffer: the CJK-aware token count and the
        // generation time measured where the deltas actually arrived.
        { tokens: action.tokens, activeMs: action.activeMs },
      )
    case 'assistant-compact-note': {
      const card = compactionFromBlock({
        text: action.text,
        compaction: action.compaction,
      })
      return updateSession(state, action.sessionId, (session) =>
        ensureAssistant(finishThinking(session), (message) =>
          appendCompaction(stripCompactNotes(message), card),
        ),
      )
    }
    case 'file-edits':
      // Its own turn's card: the host emits one tally per run, right before
      // the closing prose. Merging by path keeps a replay from doubling rows.
      return updateSession(state, action.sessionId, (session) =>
        ensureAssistant(finishThinking(session), (message) =>
          setChangesMarker({
            ...message,
            changes: mergeChanges(message.changes, action.files),
          }),
        ),
      )
    case 'thinking-append':
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) =>
          ensureAssistant(session, (message) => {
            const thinking = [...(message.thinking ?? [])]
            const last = thinking[thinking.length - 1]
            if (last && last.status === 'streaming') {
              thinking[thinking.length - 1] = { ...last, text: last.text + action.text }
            } else {
              thinking.push({
                id: crypto.randomUUID(),
                text: action.text,
                status: 'streaming',
                startedAt: Date.now(),
              })
            }
            return { ...message, thinking }
          }),
        ),
        action.sessionId,
        action.text.length,
        { tokens: estimateTokens(action.text) },
      )
    case 'thinking-finish':
      return updateSession(state, action.sessionId, (session) => finishThinking(session))
    case 'replace-messages':
      return updateSession(state, action.sessionId, (session) => {
        // 正在跑的会话 / 已有正文时勿被迟到的 resume 覆盖。别的会话在跑不影响本会话。
        //
        // "Running" alone must NOT refuse the page: a client that joined late
        // has a run slot (replayed `state:run`) but no transcript yet, and
        // bailing there left the chat blank under a live turn. Protect rendered
        // messages, not the run claim.
        if (
          session.messages.length > 0 &&
          (sessionOwnsRun(state, action.sessionId) || session.bodyLoaded)
        ) {
          return { ...session, bodyLoaded: true }
        }
        const messages = action.messages.map((m) => ({ ...m, thinking: m.thinking ?? [] }))
        return {
          ...session,
          messages,
          bodyLoaded: true,
          slot: null,
          streamText: '',
          streamFading: false,
          ...withHistorySurfaces(session, messages),
        }
      })
    case 'history-page': {
      const target = state.sessions.find((item) => item.id === action.sessionId)
      if (!target) return state
      const cursor: HistoryCursor = { start: action.start, hasMore: action.hasMore }
      const historyBySession = { ...state.historyBySession, [action.sessionId]: cursor }
      // A late initial page must not overwrite a live turn; prepending older
      // blocks is always safe (they sit above everything already rendered).
      // Again the guard is "there is something to protect", not "a run is
      // claimed": a late joiner's run slot arrives before its transcript.
      if (
        !action.prepend &&
        target.messages.length > 0 &&
        (sessionOwnsRun(state, action.sessionId) || target.bodyLoaded)
      ) {
        return { ...state, historyBySession }
      }
      const messages = action.prepend ? [...action.messages, ...target.messages] : action.messages
      return {
        ...state,
        historyBySession,
        sessions: state.sessions.map((item) =>
          item.id === action.sessionId
            ? action.prepend
              ? {
                  ...item,
                  messages,
                  bodyLoaded: true,
                  ...withPrependedSurfaces(item, messages),
                }
              : touchSession({
                  ...item,
                  messages,
                  bodyLoaded: true,
                  slot: null,
                  streamText: '',
                  streamFading: false,
                  ...withHistorySurfaces(item, messages),
                })
            : item,
        ),
      }
    }
    default:
      return state
  }
}

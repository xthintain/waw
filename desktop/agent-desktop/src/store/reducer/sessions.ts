// reducer 分族 —— 会话与项目列表：增删、选中、置顶/归档、hydrate 与 id 重绑。
import { pruneRunMetaMap } from '../../lib/run-meta-store'
import type { AppState } from '../../types'
import type { Action } from '../actions'
import { ensureSessions, pickActiveSessionId, updateSession } from '../session-mutations'
import { revealReportPane } from './pane'

type SessionsAction = Extract<
  Action,
  {
    type:
      | 'add-session'
      | 'attach-session'
      | 'draft'
      | 'rename-session'
      | 'session-model'
      | 'session-project'
      | 'select-session'
      | 'select-project'
      | 'add-project'
      | 'toggle-session-pin'
      | 'toggle-session-archive'
      | 'delete-session'
      | 'toggle-project-pin'
      | 'rename-project'
      | 'project-kind'
      | 'toggle-project-archive'
      | 'delete-project'
      | 'hydrate'
      | 'rebase-session-id'
  }
>

export function reduceSessions(state: AppState, action: SessionsAction): AppState {
  switch (action.type) {
    case 'add-session':
      return {
        ...state,
        sessions: [...state.sessions, action.session],
        activeSessionId: action.session.id,
        dialog: null,
        palette: false,
      }
    case 'attach-session': {
      // Already there (a reload raced the attach): keep the loaded copy.
      if (state.sessions.some((session) => session.id === action.session.id)) return state
      return { ...state, sessions: [...state.sessions, action.session] }
    }
    case 'draft':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        draft: action.draft,
      }))
    case 'rename-session':
      return updateSession(state, action.id, (session) =>
        session.title === action.title ? session : { ...session, title: action.title },
      )
    case 'session-model':
      return updateSession(state, action.sessionId, (session) =>
        session.modelId === action.modelId ? session : { ...session, modelId: action.modelId },
      )
    case 'session-project':
      return updateSession(state, action.sessionId, (session) =>
        session.projectId === action.projectId
          ? session
          : { ...session, projectId: action.projectId },
      )
    case 'select-session': {
      if (!state.sessions.some((session) => session.id === action.id)) return state
      // Usage and stats are read per conversation; switching only moves focus.
      return revealReportPane({
        ...state,
        activeSessionId: action.id,
        dialog: null,
      })
    }
    case 'select-project': {
      const session =
        state.sessions.find((item) => item.projectId === action.id && !item.archived) ??
        state.sessions.find((item) => item.projectId === action.id)
      if (!session) return { ...state, dialog: null }
      return revealReportPane({
        ...state,
        activeSessionId: session.id,
        dialog: null,
      })
    }
    case 'add-project':
      return {
        ...state,
        projects: [...state.projects, action.project],
        sessions: [...state.sessions, action.session],
        activeSessionId: action.session.id,
        dialog: null,
      }
    case 'toggle-session-pin':
      return updateSession(state, action.id, (session) => ({
        ...session,
        pinned: !session.pinned,
      }))
    case 'toggle-session-archive':
      return updateSession(state, action.id, (session) => ({
        ...session,
        archived: !session.archived,
        pinned: session.archived ? session.pinned : false,
      }))
    case 'delete-session': {
      const target = state.sessions.find((session) => session.id === action.id)
      if (!target) return state
      const sessions = state.sessions.filter((session) => session.id !== action.id)
      const runTrailBySession = { ...state.runTrailBySession }
      delete runTrailBySession[action.id]
      let lastRunMetaBySession = state.lastRunMetaBySession
      if (lastRunMetaBySession && action.id in lastRunMetaBySession) {
        lastRunMetaBySession = { ...lastRunMetaBySession }
        delete lastRunMetaBySession[action.id]
      }
      return ensureSessions({
        ...state,
        sessions,
        runTrailBySession,
        lastRunMetaBySession,
        reportRevealPending: state.reportRevealPending.filter((id) => id !== action.id),
        // Both lists are keyed by conversation; a deleted id must not linger.
        sidePaneDismissed: state.sidePaneDismissed.filter((id) => id !== action.id),
        activeSessionId: pickActiveSessionId(
          sessions,
          target.projectId,
          state.activeSessionId === action.id ? undefined : state.activeSessionId,
        ),
      })
    }
    case 'toggle-project-pin':
      return {
        ...state,
        projects: state.projects.map((project) =>
          project.id === action.id ? { ...project, pinned: !project.pinned } : project,
        ),
      }
    case 'rename-project':
      return {
        ...state,
        projects: state.projects.map((project) =>
          project.id === action.id && project.name !== action.name
            ? { ...project, name: action.name }
            : project,
        ),
      }
    case 'project-kind':
      return {
        ...state,
        projects: state.projects.map((project) =>
          project.id === action.id && project.kind !== action.kind
            ? { ...project, kind: action.kind }
            : project,
        ),
      }
    case 'toggle-project-archive': {
      const project = state.projects.find((item) => item.id === action.id)
      if (!project) return state
      const archived = !project.archived
      return {
        ...state,
        projects: state.projects.map((item) =>
          item.id === action.id
            ? { ...item, archived, pinned: archived ? false : item.pinned }
            : item,
        ),
        sessions: state.sessions.map((session) =>
          session.projectId === action.id
            ? { ...session, archived, pinned: archived ? false : session.pinned }
            : session,
        ),
      }
    }
    case 'delete-project': {
      const projects = state.projects.filter((project) => project.id !== action.id)
      const removedIds = new Set(
        state.sessions
          .filter((session) => session.projectId === action.id)
          .map((session) => session.id),
      )
      const sessions = state.sessions.filter((session) => session.projectId !== action.id)
      let lastRunMetaBySession = state.lastRunMetaBySession
      if (lastRunMetaBySession && removedIds.size > 0) {
        const nextMeta = { ...lastRunMetaBySession }
        let changed = false
        for (const id of removedIds) {
          if (id in nextMeta) {
            delete nextMeta[id]
            changed = true
          }
        }
        if (changed) lastRunMetaBySession = nextMeta
      }
      return ensureSessions({
        ...state,
        projects,
        sessions,
        lastRunMetaBySession,
        activeSessionId: pickActiveSessionId(
          sessions,
          undefined,
          state.sessions.find((session) => session.id === state.activeSessionId)?.projectId ===
            action.id
            ? undefined
            : state.activeSessionId,
        ),
      })
    }
    case 'hydrate': {
      // Don't steal focus / wipe bubbles mid-run or after the user already typed.
      // Only THIS conversation's run matters: another chat's turn must not stop
      // the sidebar from hydrating.
      if (state.runsBySession[state.activeSessionId]) return state
      const current = state.sessions.find((s) => s.id === state.activeSessionId)
      const keepFocus =
        current &&
        (current.messages.length > 0 || current.draft.trim().length > 0) &&
        !action.sessions.some((s) => s.id === current.id)
      if (keepFocus) {
        // Meta list arrived but active chat is a local/new session not yet in SQLite.
        const merged = [...action.sessions.filter((s) => s.id !== current.id), current]
        const lastRunMetaBySession = state.lastRunMetaBySession
          ? pruneRunMetaMap(
              state.lastRunMetaBySession,
              merged.map((s) => s.id),
            )
          : state.lastRunMetaBySession
        return revealReportPane({
          ...state,
          projects: action.projects.length > 0 ? action.projects : state.projects,
          sessions: merged,
          lastRunMetaBySession,
          activeSessionId: current.id,
        })
      }
      const lastRunMetaBySession = state.lastRunMetaBySession
        ? pruneRunMetaMap(
            state.lastRunMetaBySession,
            action.sessions.map((s) => s.id),
          )
        : state.lastRunMetaBySession
      return revealReportPane({
        ...state,
        projects: action.projects,
        lastRunMetaBySession,
        sessions: action.sessions.map((incoming) => {
          const prev = state.sessions.find((s) => s.id === incoming.id)
          if (prev && (prev.bodyLoaded || prev.messages.length > 0)) {
            return {
              ...incoming,
              messages: prev.messages,
              bodyLoaded: prev.bodyLoaded,
              draft: prev.draft,
              slot: prev.slot,
              streamText: prev.streamText,
              streamFading: prev.streamFading,
              readySurfaces: prev.readySurfaces,
              activeSurface: prev.activeSurface,
              surfacePinned: prev.surfacePinned,
            }
          }
          return incoming
        }),
        activeSessionId: action.sessions.some((s) => s.id === state.activeSessionId)
          ? state.activeSessionId
          : action.activeSessionId,
      })
    }
    case 'rebase-session-id': {
      if (action.fromId === action.toId) return state
      // The id of a conversation can change mid-run (placeholder → persisted
      // run id). Everything keyed by that conversation must move with it, or
      // the live meter and the owner flag would be orphaned under the old id.
      const { [action.fromId]: movedContext, ...restContext } = state.contextBySession
      const { [action.fromId]: movedUsage, ...restUsage } = state.usageBySession
      const { [action.fromId]: movedAttachments, ...restAttachments } = state.attachmentsBySession
      const { [action.fromId]: movedHistory, ...restHistory } = state.historyBySession
      const { [action.fromId]: movedRun, ...restRuns } = state.runsBySession
      const { [action.fromId]: movedTrail, ...restTrail } = state.runTrailBySession
      const contextBySession = movedContext
        ? { ...restContext, [action.toId]: movedContext }
        : restContext
      const usageBySession = movedUsage ? { ...restUsage, [action.toId]: movedUsage } : restUsage
      const attachmentsBySession = movedAttachments
        ? { ...restAttachments, [action.toId]: movedAttachments }
        : restAttachments
      const historyBySession = movedHistory
        ? { ...restHistory, [action.toId]: movedHistory }
        : restHistory
      const runsBySession = movedRun ? { ...restRuns, [action.toId]: movedRun } : restRuns
      const runTrailBySession = movedTrail ? { ...restTrail, [action.toId]: movedTrail } : restTrail
      let lastRunMetaBySession = state.lastRunMetaBySession
      if (lastRunMetaBySession && action.fromId in lastRunMetaBySession) {
        const { [action.fromId]: movedMeta, ...restMeta } = lastRunMetaBySession
        lastRunMetaBySession =
          action.toId in restMeta
            ? restMeta
            : movedMeta
              ? { ...restMeta, [action.toId]: movedMeta }
              : restMeta
      }
      const activeSessionId =
        state.activeSessionId === action.fromId ? action.toId : state.activeSessionId
      const keyed = {
        contextBySession,
        usageBySession,
        attachmentsBySession,
        historyBySession,
        runsBySession,
        runTrailBySession,
        lastRunMetaBySession,
        lastRun:
          state.lastRun?.sessionId === action.fromId
            ? { ...state.lastRun, sessionId: action.toId }
            : state.lastRun,
        activeSessionId,
        runningSessionId:
          state.runningSessionId === action.fromId ? action.toId : state.runningSessionId,
      }
      if (state.sessions.some((s) => s.id === action.toId)) {
        // Target already exists — just focus it and drop the placeholder.
        return {
          ...state,
          ...keyed,
          sessions: state.sessions.filter((s) => s.id !== action.fromId),
        }
      }
      return {
        ...state,
        ...keyed,
        sessions: state.sessions.map((s) =>
          s.id === action.fromId ? { ...s, id: action.toId } : s,
        ),
      }
    }
    default:
      return state
  }
}

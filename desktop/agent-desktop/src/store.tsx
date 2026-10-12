import {
  createContext,
  useContext,
  useMemo,
  useReducer,
  useRef,
  type Dispatch,
  type ReactNode,
} from 'react'
import { PROJECTS, SESSIONS, stepsForDraft } from './fixtures'
import { playSteps } from './play'
import type {
  AppState,
  DialogKind,
  Mode,
  Project,
  Session,
  Slot,
  Step,
  Surface,
  ToolCard,
} from './types'

export type Action =
  | { type: 'mode'; mode: Mode }
  | { type: 'dialog'; dialog: DialogKind }
  | { type: 'draft'; sessionId: string; draft: string }
  | { type: 'select-session'; id: string }
  | { type: 'select-project'; id: string }
  | { type: 'add-project'; project: Project; session: Session }
  | { type: 'running'; running: boolean }
  | { type: 'clear-transcript'; sessionId: string }
  | { type: 'user'; sessionId: string; id: string; text: string }
  | { type: 'assistant'; sessionId: string; id: string }
  | { type: 'assistant-text'; sessionId: string; text: string }
  | { type: 'slot'; sessionId: string; slot: Slot | null }
  | { type: 'settle-slot'; sessionId: string }
  | { type: 'stream'; sessionId: string; text: string; fading: boolean }
  | { type: 'tool'; sessionId: string; tool: ToolCard }
  | { type: 'tool-done'; sessionId: string; id: string }
  | { type: 'active-surface'; sessionId: string; surface: Surface }

function initialState(): AppState {
  return {
    mode: 'standard',
    dialog: null,
    projects: PROJECTS,
    sessions: SESSIONS,
    activeSessionId: SESSIONS[0].id,
    running: false,
  }
}

function updateSession(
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

function patchAssistant(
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

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'mode':
      return { ...state, mode: action.mode }
    case 'dialog':
      return { ...state, dialog: action.dialog }
    case 'draft':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        draft: action.draft,
      }))
    case 'select-session':
      return state.sessions.some((session) => session.id === action.id)
        ? { ...state, activeSessionId: action.id, dialog: null }
        : state
    case 'select-project': {
      const session = state.sessions.find((item) => item.projectId === action.id)
      if (!session) return { ...state, dialog: null }
      return { ...state, activeSessionId: session.id, dialog: null }
    }
    case 'add-project':
      return {
        ...state,
        projects: [...state.projects, action.project],
        sessions: [...state.sessions, action.session],
        activeSessionId: action.session.id,
        dialog: null,
      }
    case 'running':
      return { ...state, running: action.running }
    case 'clear-transcript':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        messages: [],
        slot: null,
        streamText: '',
        streamFading: false,
        readySurfaces: [],
        activeSurface: null,
      }))
    case 'user':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        messages: [
          ...session.messages,
          { id: action.id, role: 'user', text: action.text, tools: [] },
        ],
      }))
    case 'assistant':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        messages: [...session.messages, { id: action.id, role: 'assistant', text: '', tools: [] }],
      }))
    case 'assistant-text':
      return updateSession(state, action.sessionId, (session) =>
        patchAssistant(session, (message) => ({ ...message, text: action.text })),
      )
    case 'slot':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        slot: action.slot,
      }))
    case 'settle-slot':
      return updateSession(state, action.sessionId, (session) =>
        session.slot ? { ...session, slot: { ...session.slot, running: false } } : session,
      )
    case 'stream':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        streamText: action.text,
        streamFading: action.fading,
      }))
    case 'tool':
      return updateSession(state, action.sessionId, (session) => {
        const ready = session.readySurfaces.includes(action.tool.surface)
          ? session.readySurfaces
          : [...session.readySurfaces, action.tool.surface]
        const withTool = patchAssistant(session, (message) => ({
          ...message,
          tools: [...message.tools, action.tool],
        }))
        return {
          ...withTool,
          readySurfaces: ready,
          activeSurface: action.tool.surface,
          slot: {
            key: action.tool.id,
            kind: 'tool',
            title: action.tool.name,
            description: action.tool.description,
            running: true,
          },
        }
      })
    case 'tool-done':
      return updateSession(state, action.sessionId, (session) => {
        const next = patchAssistant(session, (message) => ({
          ...message,
          tools: message.tools.map((tool) =>
            tool.id === action.id ? { ...tool, status: 'done' } : tool,
          ),
        }))
        const slot =
          next.slot && next.slot.key === action.id ? { ...next.slot, running: false } : next.slot
        return { ...next, slot }
      })
    case 'active-surface':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        activeSurface: action.surface,
      }))
    default:
      return state
  }
}

type DesktopApi = {
  state: AppState
  dispatch: Dispatch<Action>
  setMode: (mode: Mode) => void
  send: () => void
  session: Session
  project: Project | undefined
}

const DesktopContext = createContext<DesktopApi | null>(null)

export function DesktopProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, initialState)
  const abortRef = useRef<AbortController | null>(null)

  const session =
    state.sessions.find((item) => item.id === state.activeSessionId) ?? state.sessions[0]
  const project = state.projects.find((item) => item.id === session.projectId)

  const api = useMemo<DesktopApi>(() => {
    const start = (sessionId: string, steps: Step[]) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      dispatch({ type: 'running', running: true })
      dispatch({ type: 'draft', sessionId, draft: '' })
      void playSteps(sessionId, steps, dispatch, controller.signal).finally(() => {
        if (abortRef.current !== controller) return
        dispatch({ type: 'running', running: false })
        dispatch({ type: 'settle-slot', sessionId })
      })
    }

    return {
      state,
      dispatch,
      setMode: (mode) => dispatch({ type: 'mode', mode }),
      send: () => {
        const text = session.draft.trim()
        if (!text || state.running) return
        start(session.id, stepsForDraft(text))
      },
      session,
      project,
    }
  }, [state, session, project])

  return <DesktopContext.Provider value={api}>{children}</DesktopContext.Provider>
}

export function useDesktop(): DesktopApi {
  const api = useContext(DesktopContext)
  if (!api) throw new Error('DesktopProvider missing')
  return api
}

export type Mode = 'standard' | 'focus'

export type DialogKind = 'open' | 'create' | 'remote' | null

export type Surface = 'diff' | 'browser' | 'console' | 'model'

export type Project = {
  id: string
  name: string
  kind: 'local' | 'remote'
  location: string
}

export type ToolCard = {
  id: string
  name: string
  description: string
  status: 'running' | 'done'
  args: string
  result: string
  surface: Surface
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools: ToolCard[]
}

export type Slot = {
  key: string
  kind: 'task' | 'tool'
  title: string
  description: string
  running: boolean
}

export type Step =
  | { type: 'user'; text: string }
  | { type: 'task'; text: string }
  | { type: 'body'; text: string }
  | {
      type: 'tool'
      name: string
      description: string
      args: string
      result: string
      surface: Surface
    }

export type Session = {
  id: string
  projectId: string
  title: string
  when: string
  messages: ChatMessage[]
  slot: Slot | null
  streamText: string
  streamFading: boolean
  readySurfaces: Surface[]
  activeSurface: Surface | null
  draft: string
}

export type AppState = {
  mode: Mode
  dialog: DialogKind
  projects: Project[]
  sessions: Session[]
  activeSessionId: string
  running: boolean
}

import type { BackgroundSelection, Scrim } from './plugin/types'

export type Mode = 'standard' | 'focus'

export type DialogKind = 'open' | 'create' | 'remote' | 'settings' | 'model' | null

export type { BackgroundSelection, Scrim }

export type Surface = 'diff' | 'browser' | 'console' | 'model'

export type Project = {
  id: string
  name: string
  kind: 'local' | 'remote'
  location: string
  pinned: boolean
  archived: boolean
  createdAt: number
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

/** 对齐 web AssistantThinkingBlock */
export type ThinkingPart = {
  id: string
  text: string
  status: 'streaming' | 'done'
  startedAt: number
  finishedAt?: number
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools: ToolCard[]
  /** 结构化思考块（勿塞进 markdown 引用） */
  thinking: ThinkingPart[]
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
  createdAt: number
  updatedAt: number
  pinned: boolean
  archived: boolean
  messages: ChatMessage[]
  /** false = 仅元数据（来自 meta.sqlite）；点开后再从 JSONL resume 正文 */
  bodyLoaded: boolean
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
  palette: boolean
  background: BackgroundSelection | null
  projects: Project[]
  sessions: Session[]
  activeSessionId: string
  running: boolean
  /** 本轮运行阶段文案（TUI open 块 / 工具中），对齐 web 状态感 */
  runPhase: string | null
  runStartedAt: number | null
}

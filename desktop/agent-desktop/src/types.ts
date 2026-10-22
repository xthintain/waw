import type { BackgroundSelection, Scrim } from './plugin/types'

export type Mode = 'standard' | 'focus'

export type DialogKind = 'open' | 'create' | 'settings' | 'model' | 'remote' | null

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
  status: 'running' | 'done' | 'error'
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
  /**
   * Last finished run's average generation speed (tok/s).
   * Persisted in meta.sqlite; cleared when the session/project is deleted.
   */
  avgTokPerSec: number | null
  slot: Slot | null
  streamText: string
  streamFading: boolean
  readySurfaces: Surface[]
  activeSurface: Surface | null
  draft: string
}

/** Authoritative context accounting, mirrored from the TUI host's context_stats. */
export type ContextStats = {
  usedTokens: number
  limitTokens: number
  thresholdTokens: number
  compressed: boolean
  compressing?: boolean
  enabled?: boolean
  updatedAt: number
}

/** 聊天页右上角：上下文占用与本轮平均生成速度。 */
export type UsageMeter = {
  /** 本轮开始时宿主上报的上下文 token；0 表示还没有上报。 */
  ctxUsed: number
  /** 宿主上报的窗口上限；0 表示改用当前模型的 contextTokens。 */
  ctxCap: number
  /** 本轮已生成的字符（正文 + 思考；不含工具等待间隙）。 */
  outChars: number
  /** Accumulated ms spent in active generation bursts only. */
  genActiveMs: number
  /** Timestamp of the last counted output chunk; null before first chunk. */
  lastChunkAt: number | null
  /** Legacy-host fallbacks; context_stats wins when present. */
  thresholdTokens?: number
  compressed?: boolean
  compressing?: boolean
}

export type AppState = {
  mode: Mode
  dialog: DialogKind
  palette: boolean
  background: BackgroundSelection | null
  projects: Project[]
  sessions: Session[]
  activeSessionId: string
  /** Per-session context accounting; survives session switches. */
  contextBySession: Record<string, ContextStats>
  running: boolean
  /** Which conversation owns the current run (the host runs one at a time). */
  runningSessionId: string | null
  /** 本轮运行阶段文案（TUI open 块 / 工具中），对齐 web 状态感 */
  runPhase: string | null
  runStartedAt: number | null
  usage: UsageMeter
}

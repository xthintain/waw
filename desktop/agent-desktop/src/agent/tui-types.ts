/** Subset of TUI AgentEvent / StreamBlock shapes the desktop mapper needs. */

export type TuiToolStatus = 'run' | 'done' | 'err'

export type TuiStreamBlock =
  | { kind: 'user'; text: string }
  | { kind: 'open'; label: string }
  | { kind: 'thinking'; text: string; ms?: number }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      name: string
      status: TuiToolStatus
      durationMs?: number
      note?: string
      output?: string
    }
  | { kind: 'close'; label?: string; live?: boolean }
  | { kind: 'meta'; text: string; err?: boolean }

export type TuiAgentEvent =
  | { type: 'block'; block: TuiStreamBlock }
  | { type: 'state'; state: 'idle' | 'run' | 'done' | 'err' }
  | { type: 'metrics'; metrics: Record<string, unknown> }
  | { type: 'hitl'; id: string; prompt: string; suggest?: string }
  | { type: 'hitlDone'; id: string }
  | { type: 'pluginMount'; request: unknown }
  | { type: 'pluginStatus'; uiId: string; lifecycle: string }
  | { type: 'pluginUnmount'; uiId: string }
  | { type: 'pluginServers'; servers: unknown[] }
  | { type: 'host'; state: string }

export type TuiModuleRow = {
  id: string
  summary?: string
  required?: boolean
  enabled?: boolean
  needs?: string[]
}

export type TuiModulesView = {
  via: string
  reason: string
  modules: TuiModuleRow[]
  groups: Array<{ id: string; summary: string; members: string[] }>
}

export type TuiServerRow = {
  id: string
  name: string
  transport: string
  state: string
  toolCount: number
  pids: number[]
  enabled: boolean
  origin: string
  error?: string
}

export type TuiToolEntry = {
  kind: string
  name: string
  desc: string
  state: string
}

export type TuiSessionMeta = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspaceRoot: string
  projectId?: string
  pinned?: boolean
  archived?: boolean
}

export type TuiProjectMeta = {
  id: string
  name: string
  kind: 'local' | 'remote'
  location: string
  pinned: boolean
  archived: boolean
  createdAt: number
}

export type TuiLlmSnapshot = {
  model: string
  reasoning: string
  ctxCap: number
  activeProvider: string | null
  providers: Array<{ id: string; label?: string; model?: string; baseUrl: string }>
}

export type TuiApplyLlmPatch = {
  model?: string
  baseUrl?: string
  apiKey?: string
  wireFormat?: string
  provider?: string
  contextTokens?: number
  persist?: boolean
}

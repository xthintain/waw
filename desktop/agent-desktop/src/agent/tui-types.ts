/** Subset of TUI AgentEvent / StreamBlock shapes the desktop mapper needs. */

import type { ToolHookReport } from '@waw/shared-types'

export type TuiToolStatus = 'run' | 'done' | 'err'

export type TuiAttachmentMeta = {
  name: string
  size: number
  contentType: string
}

export type TuiStoredAttachment = {
  /** SHA-256 hex — the host's content-addressed id. */
  id: string
  filename: string
  contentType: string
  size: number
  createdAt?: number
}

export type TuiStreamBlock =
  | { kind: 'user'; text: string; attachments?: TuiAttachmentMeta[] }
  | { kind: 'open'; label: string }
  | { kind: 'thinking'; text: string; ms?: number }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      name: string
      status: TuiToolStatus
      durationMs?: number
      note?: string
      intent?: string
      output?: string
      /** Pairs the call with its result run/HITL, as the web agent does. */
      callId?: string
      /** SyntaxGuard / LineCountGuard reports, on the finished block only. */
      hooks?: ToolHookReport[]
      /** The model turn's reasoning behind this call (the card's "think" beat). */
      thinking?: string
      /** Wall span of that reasoning, stamped by the kernel's run loop. */
      thinkingMs?: number
    }
  | { kind: 'close'; label?: string; live?: boolean }
  | { kind: 'meta'; text: string; err?: boolean; metaKind?: 'compaction' }

export type TuiContextStats = {
  usedTokens: number
  limitTokens: number
  thresholdTokens: number
  compressed: boolean
  compressing?: boolean
  enabled?: boolean
  reason?: string
}

/**
 * Which conversation/run the event belongs to. The host stamps the id captured
 * at run start plus a per-run requestId, so a background run cannot write into
 * the session the user just switched to (same binding the web agent uses).
 */
/**
 * One gallery card, mirroring the TUI/web `ui::present` contract.
 *
 * `path` is a workspace file the host serves for the lifetime of the request
 * (`GET /present/:hitlId/:itemId`); `url`/`dataUrl` are used as-is.
 */
export type TuiPresentItem = {
  id?: string
  kind: 'image' | 'file' | 'mermaid' | 'markdown' | 'text' | 'html'
  title?: string
  caption?: string
  path?: string
  url?: string
  dataUrl?: string
  mermaid?: string
  markdown?: string
  text?: string
  html?: string
  filename?: string
}

export type TuiPresentRequest = {
  prompt?: string
  mode?: 'pick_one' | 'pick_many' | 'confirm'
  allowSkip?: boolean
  layout?: 'nine' | 'grid' | 'list' | 'row' | 'custom'
  css?: string
  html?: string
  items: TuiPresentItem[]
}

export type TuiAgentEvent = { sessionId?: string; requestId?: string } & (
  | { type: 'block'; block: TuiStreamBlock }
  | { type: 'state'; state: 'idle' | 'run' | 'done' | 'err' }
  | { type: 'metrics'; metrics: Record<string, unknown> }
  | ({ type: 'context_stats' } & TuiContextStats)
  /*
   * The lifecycle/state half of the web agent's `AgentStreamEvent`. The TUI
   * emits the same names so a mapper can be written once; only the transport
   * differs (SSE there, WebSocket here). Events this shell does not render yet
   * are still typed, so the wire shape cannot silently drift.
   */
  | { type: 'session_updated'; title: string }
  | {
      type: 'run_started'
      startedAt: string
      model?: string
      effort?: string
      limitTokens?: number
      thresholdTokens?: number
    }
  | { type: 'run_timing'; elapsedMs: number; endedAt: string }
  | { type: 'run_ended'; outcome: 'done' | 'interrupted' }
  | {
      type: 'interrupted'
      reason: 'user_interrupt' | 'client_abort' | 'regenerate' | 'disconnect'
    }
  | { type: 'error'; message: string }
  | { type: 'queued'; seq: number; text: string }
  | { type: 'goal_updated'; goal: unknown }
  | { type: 'plan_updated'; plan: unknown }
  | { type: 'goal_iteration'; iteration: number }
  | { type: 'plugins_updated'; ts: number; reason?: string }
  | {
      type: 'workflow_run_updated'
      runId: string
      status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
    }
  | {
      type: 'hitl'
      id: string
      prompt: string
      suggest?: string
      callId?: string
      kind?: 'shell_approval' | 'tool_approval' | 'ask_human' | 'present'
      /** `kind: 'present'`: the gallery to draw instead of a text prompt. */
      present?: TuiPresentRequest
    }
  | { type: 'hitlDone'; id: string }
  | { type: 'hitl_resolved'; id: string; callId?: string }
  | { type: 'pluginMount'; request: unknown }
  | { type: 'pluginStatus'; uiId: string; lifecycle: string }
  | { type: 'pluginUnmount'; uiId: string }
  | { type: 'pluginServers'; servers: unknown[] }
  | { type: 'host'; state: string; instance?: string }
)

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
  /** Last finished run average generation speed (tok/s). */
  avgTokPerSec?: number | null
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
  contextTokens?: number
  /** Soft compaction threshold as a fraction of contextTokens. */
  compactThreshold?: number
  /** Wire of the provider currently in force. */
  wireFormat?: string
  activeProvider: string | null
  providers: Array<{
    id: string
    label?: string
    model?: string
    baseUrl: string
    wireFormat?: string
  }>
}

export type TuiCompactResult = {
  ok: boolean
  note?: string
  report?: unknown
  reason?: 'busy' | 'disabled' | 'nothing' | 'pending' | 'error'
  compressing?: boolean
}

export type TuiApplyLlmPatch = {
  model?: string
  baseUrl?: string
  apiKey?: string
  wireFormat?: string
  provider?: string
  contextTokens?: number
  /** Fraction of contextTokens that triggers auto-compact (0–1). */
  compactThreshold?: number
  persist?: boolean
}

export type TuiWorkflowRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

/**
 * The run summary the workflow module keeps in memory. `sandboxMode` is
 * `'in-process'` here: unlike web, a TUI run shares the host process, and the
 * UI says so instead of implying isolation it does not have.
 */
export type TuiWorkflowRun = {
  id: string
  sessionId: string
  templateId?: string
  status: TuiWorkflowRunStatus
  sandboxMode: 'in-process'
  createdAt: string
  endedAt?: string
  error?: string
  outputs?: Record<string, unknown>
  currentNodeId?: string
  progress?: { done: number; total: number }
}

export type TuiWorkflowTemplate = {
  id: string
  name: string
  description: string
  /** The ComfyUI-shaped graph; the panel only forwards it back to the host. */
  prompt: Record<string, unknown>
  resources?: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

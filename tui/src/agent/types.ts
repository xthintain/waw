// agent/types.ts — kernel-wide contracts. Self-contained ToolDefinition/CallToolResult:
// the TUI forks standalone and does not depend on @waw/shared-types.
import type { LlmMessage, LlmOpenAiTool, LlmStreamItem } from '@waw/llm-compat'
import type { ActionQueue } from './action-queue.js'

/** Tool definition (MCP-shaped, used by the registry and OpenAI tool schema). */
export interface ToolDefinition {
  name: string
  description?: string
  inputSchema: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: string[]
    additionalProperties?: boolean
  }
  source?: 'builtin' | 'mcp' | 'skill' | 'plugin'
  category?: string
  usage?: string
}

/** Post-tool hook report (SyntaxGuard / LineCountGuard); always for UI, inject=true also appended into content for the model. */
export interface ToolHookReport {
  pluginId: string
  name: string
  status: 'pass' | 'fail' | 'skip'
  inject: boolean
  summary: string
  detail?: string
}

/** MCP-style tool result. */
export interface CallToolResult {
  content: Array<{ type: 'text'; text: string } | { type: 'json'; json: unknown }>
  isError?: boolean
  hooks?: ToolHookReport[]
}

/** Session-level advertise switch, shared with `shell::disable` / `shell::enable`. */
export interface ToolSurfaceView {
  /** Admit a runtime-registered tool to this run's advertise list. */
  advertise(names: string[]): string[]
  disable(name: string): void
  enable(names: string[]): string[]
  enableAll(): string[]
  statusSnapshot(): {
    disabled: string[]
    advertised: string[]
    builtins: string[]
    externa: string[]
  }
}

/** Tool execution context. */
export interface ToolContext {
  requestId: string
  signal: AbortSignal
  /** Workspace root — enforced by the fs/shell path fences. */
  workspaceRoot: string
  /** Current run's session id (plan/goal/title scoping). */
  sessionId?: string
  /** Present in a real run; absent in unit tests that call a handler directly. */
  toolSurface?: ToolSurfaceView
  /** User approved this shell command via HITL — skip the blacklist. */
  bypassShellBlacklist?: boolean
  /** User approved this tool name via HITL — skip the tool blacklist. */
  bypassToolBlacklist?: boolean
}

/** Tool handler: parse args, run, return an MCP result. */
export type ToolHandler = (
  args: Record<string, unknown>,
  ctx: ToolContext,
) => Promise<CallToolResult>

/** A registered tool (definition + handler). */
export interface RegisteredTool {
  definition: ToolDefinition
  handler: ToolHandler
}

/** OpenAI tool schema (parameters = inputSchema). */
export type OpenAiTool = LlmOpenAiTool

/** A pending human-in-the-loop question. `id` maps to HitlData.id / feed.respond. */
export interface PendingHitl {
  id: string
  callId: string
  kind: 'shell_approval' | 'tool_approval' | 'ask_human'
  prompt: string
  shell?: { command: string; matchedRule: string }
}

/** Snapshot handed to persistence after each LLM turn. */
export interface TurnSnapshot {
  messages: LlmMessage[]
  blocks: StreamBlock[]
  title: string
}

/** Per-run active-work accounting, measured by the runner and folded into the
 *  conversation ledger when the close block lands. HITL human waits excluded. */
export interface CloseStats {
  /** Active work total = llmMs + toolMs. */
  durationMs: number
  /** Time spent streaming model responses. */
  llmMs: number
  /** Time spent executing tools (approval re-runs included). */
  toolMs: number
  /** Number of tool calls executed this run. */
  toolCount: number
}

/** Block shape the UI renders (structurally identical to ui-state/model's StreamBlock). */
export type StreamBlock =
  | { kind: 'user'; text: string }
  | { kind: 'open'; label: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      name: string
      status: 'run' | 'done' | 'err'
      durationMs?: number
      note?: string
      /** Model-authored one-liner (`args.description`), separate from `note`. */
      intent?: string
      output?: string
    }
  | { kind: 'close'; label?: string; stats?: CloseStats }
  | { kind: 'meta'; text: string; err?: boolean; metaKind?: 'compaction' }

/** Parameters for one agent run. `deps` is passed separately to runAgent. */
export interface RunParams {
  prompt: string
  /** The session this run belongs to; tools use it for session-scoped state. */
  sessionId?: string
  signal: AbortSignal
  messages: LlmMessage[]
  /** Re-evaluated every LLM call so the surface gating stays current. */
  tools: () => LlmOpenAiTool[]
  workspaceRoot: string
  systemPrompt?: string
  /** Resolve when the user answers the HITL id. */
  onHtl: (id: string, prompt: string) => Promise<string>
  /** Fired after each completed LLM turn so composition can persist. */
  onTurnEnd?: (snapshot: TurnSnapshot) => void
  /**
   * Periodic checkpoint while a run is streaming. The session file is otherwise
   * written only in `onTurnEnd`, so a killed host lost the whole turn (and a
   * brand-new conversation had no file at all). Throttled by the runner; the
   * snapshot is a copy so an in-flight save cannot observe later mutations.
   */
  onProgress?: (snapshot: TurnSnapshot) => void
  /**
   * The run's live queue for user messages typed mid-turn. When present, the
   * runner drains it at the start of every turn, merging consecutive entries
   * into one injected user message (plus a priority reminder), so interjections
   * are answered within the same run instead of being dropped.
   */
  actionQueue?: ActionQueue
  /**
   * Hard cap on model turns for this run (one turn = one LLM round plus the
   * tools it requested). `cmd::subagent` uses it so a dispatched child cannot
   * loop forever; the main conversation leaves it unset.
   */
  maxRounds?: number
}

export type { LlmMessage, LlmStreamItem, LlmOpenAiTool }

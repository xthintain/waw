/** UI data model — the shape the frontend renders. Service feed is deferred; a stub fills this. */
import type {
  TuiAttachmentMeta,
  TuiCompactionSummary,
  TuiNotice,
  TuiToolStatus,
} from '@waw/shared-types'
import type { PresentRequestWire } from '../plugin/present-contract.js'
import type { FileEditSummary, HitlOption, ToolHookReport } from '../agent/types.js'
import type { ParallelResultBlock } from '../feed/parallel/types.js'
// Type-only: the classifier itself does filesystem work and lives with the
// session store; the UI only carries its answer.
import type { SessionScope } from '../local/session-scope.js'

export type ToolStatus = TuiToolStatus

/** Active-work accounting carried by a run's closing block (see agent CloseStats). */
export interface CloseStats {
  /** Active work total = llmMs + toolMs. */
  durationMs: number
  /** Time spent streaming model responses. */
  llmMs: number
  /** Time spent executing tools. */
  toolMs: number
  /** Number of tool calls executed this run. */
  toolCount: number
}

/** thinking 段窗口的行数上限（逻辑行）。流式与展开两档；翻页步长独立。 */
export const THINK_STREAM_LINES = 10
export const THINK_EXPAND_LINES = 14
export const THINK_PAGE_LINES = 12

/**
 * One line / block in the living stream. A thinking block is ALWAYS one whole
 * reasoning segment (consecutive chunks are merged by the reducer), so its
 * window/scroll math has a single owner.
 */
export type StreamBlock =
  | {
      kind: 'user'
      text: string
      /**
       * Files sent with this turn. The prompt text stays exactly what the user
       * typed; the attachment list is separate so a renderer can show chips
       * without parsing the prompt.
       */
      attachments?: TuiAttachmentMeta[]
    }
  // `── label ────` — the turn's top edge, threading through the label.
  | { kind: 'open'; label: string }
  | {
      kind: 'thinking'
      text: string
      /** Wall span of the segment (first chunk → segment end), stamped by the
       *  reducer when the segment settles. Drives `thought · 4.2s`. */
      ms?: number
    }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      name: string
      status: ToolStatus
      callId?: string
      durationMs?: number
      note?: string
      /** Model-authored one-liner (`args.description`), separate from `note`. */
      intent?: string
      output?: string
      /** ctrl+o: draw the output in full instead of the capped window. */
      expanded?: boolean
      /** Post-tool guard reports; the block is the only carrier on this transport. */
      hooks?: ToolHookReport[]
      /** The model turn's reasoning behind this call (carried, not rendered here). */
      thinking?: string
      /** Wall span of that reasoning, stamped by the run loop. */
      thinkingMs?: number
      /** The patch this apply-patch call runs; drawn by the desktop's diff pane. */
      diff?: string
      /** `diff` is a truncated prefix of a larger patch. */
      diffTruncated?: boolean
    }
  // `──── done · 2.1s · llm 1.4s · tools 0.6s ──` — the turn's bottom edge. A
  // `live` close is the synthetic "working" marker shown while a turn is open.
  | { kind: 'close'; label?: string; live?: boolean; stats?: CloseStats }
  /** A system line. `err` tones it as a failure rather than a hint. */
  | {
      kind: 'meta'
      text: string
      err?: boolean
      metaKind?: 'compaction' | 'file-edits' | 'notice'
      /** Structured notice when `metaKind === 'notice'`; see `StreamBlock` in agent/types. */
      notice?: TuiNotice
      /** Structured twin of the edit tally; see `StreamBlock` in agent/types. */
      files?: FileEditSummary[]
      /** Structured compaction summary; see `StreamBlock` in agent/types. */
      compaction?: TuiCompactionSummary
    }
  /**
   * A merged parallel child's result card. It is part of the parent transcript
   * but was produced in another conversation; the child's own transcript stays
   * in its JSONL and is opened separately.
   */
  | ParallelResultBlock

/**
 * The thinking pager's view state. `index` points at the thinking block being
 * paged; `focus` owns the navigation keys (↑↓ / PgUp·PgDn / Home·End / esc)
 * while true. `offset` is the first visible LOGICAL line; `follow` pins the
 * window to the tail (streaming) and overrides `offset`.
 */
export interface ThinkView {
  index: number
  focus: boolean
  offset: number
  follow: boolean
}

/** Aligns with `@waw/llm-compat` / desktop Hub `ReasoningEffort`. */
export type Reasoning = 'off' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** Cycle order for the reasoning-effort switch (ctrl+r / `/reasoning`). */
export const REASONING_LEVELS: readonly Reasoning[] = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

/**
 * UI cycle 只走常用四档：off → low → medium → high → off。
 * `none` / `minimal` / `xhigh` / `max` 仍可经 `/reasoning <level>` 或 Agent 菜单显式设置。
 */
export const REASONING_CYCLE: readonly Reasoning[] = ['off', 'low', 'medium', 'high']

/** The next level in the cycle (wraps back to `off`). */
export function nextReasoning(current: Reasoning): Reasoning {
  const i = REASONING_CYCLE.indexOf(current)
  if (i === -1) {
    // current 是 none/minimal（显式设置）：从它之后的下一个 UI 档继续
    const rank = REASONING_LEVELS.indexOf(current)
    return REASONING_CYCLE.find((level) => REASONING_LEVELS.indexOf(level) > rank) ?? 'off'
  }
  return REASONING_CYCLE[(i + 1) % REASONING_CYCLE.length]!
}

export function isReasoningLevel(v: unknown): v is Reasoning {
  return typeof v === 'string' && (REASONING_LEVELS as readonly string[]).includes(v)
}

export interface TopMetrics {
  model: string
  reasoning: Reasoning
  ctxUsed: number
  ctxCap: number
  compactAt: number // auto-compact threshold, %
  /** Current history is (partly) represented by a summary. */
  compressed?: boolean
  /** A background model summary is in flight. */
  compressing?: boolean
  mm: boolean
  branch: string
  dirty: boolean
}

export type AgentState = 'idle' | 'run' | 'done' | 'err'

/**
 * A pending human-in-the-loop question the kernel is waiting on an answer for.
 *
 * `callId` / `kind` / `shell` carry the web agent's `human_in_the_loop` fields:
 * a client must be able to attach the prompt to the tool card that asked (not
 * merely to the conversation) and render a command before approving it.
 */
export interface HitlData {
  id: string
  prompt: string
  suggest?: string
  /** ask_human's selectable answers; shells append a custom "Other" choice. */
  options?: HitlOption[]
  callId?: string
  kind?: 'shell_approval' | 'tool_approval' | 'ask_human' | 'present'
  shell?: { command: string; matchedRule: string }
  /**
   * `kind: 'present'`: the gallery the model asked for. The terminal has no
   * gallery, so only a shell that installs a `present` sink ever sends this —
   * but the contract lives here so a client written against the web event
   * vocabulary reads it the same way.
   */
  present?: PresentRequestWire
}

/** Which palette floats over the input: `/` commands or `@` file index. */
export type PaletteKind = '/' | '@'

/** The floating palette's navigation state (its filter is derived from the input buffer). */
export interface PaletteState {
  kind: PaletteKind
  cursor: number
}

/**
 * One row of the `/resume` picker.
 *
 * `scope` is computed by the App (the only side that can do filesystem work)
 * from the session header's `workspaceRoot`; the reducer only ever moves a
 * cursor over these rows, so it stays pure.
 */
export interface SessionRow {
  id: string
  title: string
  updatedAt: number
  /** The directory recorded in the session header. May be ''. */
  workspaceRoot: string
  scope: SessionScope
}

/**
 * The `/resume` picker, or null when it is closed.
 *
 * `rows` is the WHOLE list, not the visible one: `showAll` decides whether the
 * `other` rows are drawn, and the visible list is derived by the same pure
 * helper the reducer and the renderer both call, so the key that moves the
 * cursor and the row it lands on can never disagree.
 */
export interface SessionPickerState {
  rows: SessionRow[]
  cursor: number
  /** Show sessions recorded in OTHER directories too (the `a` toggle). */
  showAll: boolean
  /** The App is still reading the list. */
  loading: boolean
}

/** The active top-level menu (index into the menu bar) + submenu open state + cursor. */
export interface MenuState {
  active: number | null
  open: boolean
  cursor: number
}

export const NO_MENU: MenuState = { active: null, open: false, cursor: 0 }

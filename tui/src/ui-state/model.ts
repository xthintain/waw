/** UI data model — the shape the frontend renders. Service feed is deferred; a stub fills this. */

export type ToolStatus = 'run' | 'done' | 'err'

/** One line / block in the living stream. */
export type StreamBlock =
  | { kind: 'user'; text: string }
  | { kind: 'open'; label: string } // ╭─◈─ agent ────
  | { kind: 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      name: string
      status: ToolStatus
      duration?: string
      note?: string
      output?: string
    }
  // `close` renders the symmetric bottom corner ╰─◈─ <label|done>. A `live`
  // close is the synthetic "working" marker shown while a turn is still open.
  | { kind: 'close'; label?: string; live?: boolean }
  | { kind: 'meta'; text: string }

export type Reasoning = 'off' | 'low' | 'medium' | 'high'

export interface TopMetrics {
  model: string
  reasoning: Reasoning
  ctxUsed: number
  ctxCap: number
  compactAt: number // auto-compact threshold, %
  mm: boolean
  branch: string
  dirty: boolean
}

export type AgentState = 'idle' | 'run' | 'done' | 'err'

/** A pending human-in-the-loop question the kernel is waiting on an answer for. */
export interface HitlData {
  id: string
  prompt: string
  suggest?: string
}

/** Which palette floats over the input: `/` commands or `@` file index. */
export type PaletteKind = '/' | '@'

/** The floating palette's navigation state (its filter is derived from the input buffer). */
export interface PaletteState {
  kind: PaletteKind
  cursor: number
}

/** The active top-level menu (index into the menu bar) + submenu open state + cursor. */
export interface MenuState {
  active: number | null
  open: boolean
  cursor: number
}

export const NO_MENU: MenuState = { active: null, open: false, cursor: 0 }

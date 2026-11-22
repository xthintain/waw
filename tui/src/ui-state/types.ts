import type {
  AgentState,
  StreamBlock,
  TopMetrics,
  PaletteKind,
  PaletteState,
  MenuState,
  HitlData,
  ThinkView,
  Reasoning,
  SessionPickerState,
  SessionRow,
} from './model.js'

import type { LayoutAction, LayoutState, PaneMeta } from '../isolated/layout-model.js'

import type { PanelState } from '../config/panel-state.js'

import type { ModelPanelState } from '../config/model-panel.js'

import type { MountedUI, PluginFileRow, PluginLifecycle, ServerRow } from '../plugin/model.js'

import type { ServerDraft } from '../plugin/server-draft.js'

export type PluginOp =
  | { op: 'add'; draft: ServerDraft }
  | { op: 'toggle' | 'remove' | 'reload'; target: 'server'; id: string }
  | { op: 'toggle' | 'remove' | 'reload'; target: 'ui'; name: string }

export interface AppState {
  metrics: TopMetrics
  agentState: AgentState
  blocks: StreamBlock[]
  /**
   * Conversation runtime ledger — accumulated ACTIVE work time (model
   * response + tool call) from completed runs, folded from each run's closing
   * block stats. Wall time between turns never counts; a queued mid-run
   * message keeps the same ledger entry (same conversation).
   */
  runtimeMs: number
  /** Wall clock when the current run started, or null when idle. Drives the
   *  live-ticking display; the precise total is folded on close. */
  turnStartedAt: number | null
  /** The prompt buffer, including any leading `/` or `@` marker. */
  input: string
  cursor: number
  palette: PaletteState | null
  layout: LayoutState
  layoutMode: boolean
  /** Index of the highlighted metric chip while in layout mode. */
  layoutFocus: number
  /** Whether the focused chip is being dragged (grabbed). */
  layoutGrabbing: boolean
  menu: MenuState
  /** Metric chip ids in their current display order (layout-reversible). */
  chipOrder: string[]
  scroll: number
  /**
   * The largest offset `scroll` may take: how many rows of content exist beyond
   * the viewport. Reported by the renderer (only it knows the heights) and used to
   * clamp here, because a stored offset that has drifted past the top costs the
   * user a step or two of wheel before anything moves. `Number.MAX_SAFE_INTEGER`
   * until the first report, which is "unbounded, we do not know yet".
   */
  scrollLimit: number
  /**
   * Index (in `blocks`) of the last block the band DRAWS right now.
   *
   * The keyboard toggles used to act on the LAST block in the transcript, which
   * is not the same thing as soon as the transcript is taller than the window:
   * `ctrl+o` expanded a tool card the user could not see while the one on screen
   * ignored the key — and on a page with four `ctrl+o expand` hints, three of them
   * were lies. Reported by the App from `fitStream`, the only place that knows
   * which blocks survived the budget.
   */
  visibleLast: number
  /** Mounted plugin UIs keyed by uiId (serializable slot descriptors only). */
  plugins: Record<string, MountedUI>
  /**
   * The ecosystem's TOOL servers — the plugins that mount no UI, including the
   * MCP ones. Kept apart from `plugins` because they are a different kind of
   * thing: a `MountedUI` exists once something has drawn itself, whereas a
   * server exists as soon as it is declared, and is usually idle.
   */
  pluginServers: ServerRow[]
  /**
   * The plugin FILES the loader found, as the App last read them.
   *
   * Mirrored rather than read live for the same reason `pluginServers` is: the
   * key router has to answer "what is under the cursor" synchronously, and the
   * loader is not the reducer's to call. It is also the only way an OFF plugin
   * can appear at all — it mounted nothing and started nothing, so without this
   * list switching one off would make it vanish with no way back.
   */
  pluginFiles: PluginFileRow[]
  /**
   * A management action the user asked for, resolved to a server id, waiting for
   * the App to perform it. The reducer must stay pure, so — like
   * `resumeRequested` and `quitRequested` — it records the INTENT and the App
   * owns the effect. Null when there is nothing to do.
   */
  pluginOp: PluginOp | null
  /** Why the last management key did nothing (a refusal worth showing). */
  pluginNotice: string | null
  /**
   * The open "add a server" line, or null when nothing is being typed. Its own
   * buffer rather than the prompt's: this text is a declaration, not a message,
   * and sharing the buffer would leak a half-typed command into the transcript.
   */
  registryAdd: string | null
  /** The open fullscreen overlay's uiId, or null. */
  overlay: string | null
  /**
   * First visible line of the plugin-help pager. Kept in state (not the pane)
   * because the reducer owns the keys — the same rule as every other cursor.
   * Clamped where it is drawn, since the wrap width is the renderer's business.
   */
  helpOffset: number
  /**
   * The `/resume` picker, or null when it is closed.
   *
   * Separate from `resumeRequested`: that field is the INTENT to read the
   * session list (cleared as soon as the App acted), while this one is the
   * surface that survives until the user picks or dismisses — the list has to
   * outlive the request that produced it.
   */
  sessionPicker: SessionPickerState | null
  /** Whether each topbar plugin widget is shown. */
  topbarOn: Record<string, boolean>
  /**
   * The panel's pending effect, waiting for the App to perform it. Recorded rather than
   * executed because the reducer must stay pure — the same reason `pluginOp` exists.
   */
  configEffect: import('../config/panel-keys.js').PanelEffect | null
  /** The model picker's pending effect, on the same rule: the reducer records, the App acts. */
  modelEffect: { kind: 'pick'; model: string } | { kind: 'close' } | null
  /** Cursor into the /plugins registry list. */
  registryCursor: number
  /**
   * Cursor into the `/modules` list, and the last refusal it produced.
   *
   * Both live here rather than in the panel's own state because the reducer is
   * what owns the keys — a panel that kept its own cursor would need the key
   * router to reach into it, which is the shape every other panel avoids.
   */
  modulesCursor: number
  /** Why the last module toggle did nothing (a refusal worth showing). */
  modulesNotice: string | null
  /**
   * A module toggle the user asked for, waiting for the App to perform it.
   *
   * Recorded rather than executed because the reducer is pure and flipping a
   * module reaches a live registry — the same shape `pluginOp` and
   * `configEffect` use, for the same reason.
   */
  modulesOp: { id: string } | null
  /**
   * The module list, as the App last read it from the feed.
   *
   * MIRRORED here rather than read live, because the key router must answer
   * "which module is under the cursor" synchronously and the feed is not the
   * reducer's to call — the same reason `termSize` and `viewRows` are mirrored.
   * The App refreshes it whenever the overlay opens or the set changes.
   */
  moduleOrder: string[]
  moduleCount: number
  /**
   * The `/tools` inventory's filter and cursor.
   *
   * The inventory has 147 rows in a normal session — far more than a terminal
   * shows — so the panel is searchable and cursor-navigable rather than a
   * read-only first screen. The cursor indexes the GROUP-ORDERED filtered list,
   * which is the order `ToolsShelf` draws; `toolCount` is that list's length,
   * mirrored here for the same reason `moduleCount` is (the key router cannot
   * reach the feed).
   */
  toolsQuery: string
  toolsCursor: number
  toolCount: number
  /**
   * The `/config` panel's own state, or null when it is closed. Its shape lives with
   * the panel (`config/panel-state`) so the keys, the rows and the drawing cannot
   * disagree about what the cursor is on.
   */
  config: PanelState | null
  /**
   * The model picker's state, or null when it is closed. Its own field rather than a mode
   * inside `config`: the two panels answer different questions, never show at once, and
   * sharing one field would make each one's state nullable inside the other.
   */
  model: ModelPanelState | null
  /** A pending human-in-the-loop question, or null when none is outstanding. */
  hitl: HitlData | null
  /**
   * The thinking pager's view (which segment is paged, its scroll offset, and
   * whether it owns the navigation keys), or null when no thinking segment has
   * been touched. A null view does NOT mean "no thinking": a streaming segment
   * still renders its capped window, and a settled one its one-line summary.
   */
  thinkView: ThinkView | null
  /** Wall clock when the current thinking segment's first chunk landed; the
   *  reducer stamps `ms` onto the block when the segment settles. */
  thinkStartedAt: number | null
  /**
   * Set by `/quit` (or File ▸ Quit). The reducer records only the REQUEST:
   * exiting is a side effect (abort the running kernel, hand the terminal
   * back), so the App performs it in a quit effect — never a pure reducer.
   */
  quitRequested: boolean
  /**
   * Set by `/resume` — reading the session files is I/O, so the reducer records
   * only the REQUEST and the App performs it. `true` means "list what can be
   * resumed"; a string is the id to open directly (`/resume <id>`). Cleared by
   * the App once it has acted, so the request fires exactly once.
   */
  resumeRequested: true | string | null
  /** Set by /new: forget the conversation, not only the visible transcript. */
  newSessionRequested: boolean
  /** Set by /compact: compact the conversation now. */
  compactRequested: boolean
  /**
   * The terminal size the TUI last saw. Owned by the App (the passive size
   * source), mirrored here only so `/help` can report it: the stream bound, the
   * wrap width and the row budget all derive from it, so a wrong value explains
   * a whole class of layout bugs and is worth being able to read off.
   */
  termSize: { columns?: number; rows?: number }
  /** Rows the body viewport can show; the page step for PgUp/PgDn. */
  viewRows: number
}

export type AppAction =
  | { type: 'append'; block: StreamBlock }
  | { type: 'setAgentState'; state: AgentState }
  | { type: 'setMetrics'; metrics: Partial<TopMetrics> }
  | { type: 'reset' }
  | { type: 'inputChar'; ch: string }
  | { type: 'inputBackspace' }
  | { type: 'inputMove'; dir: -1 | 1 }
  | { type: 'setInput'; value: string }
  | { type: 'openPalette'; kind: PaletteKind }
  | { type: 'closePalette' }
  | { type: 'paletteMove'; dir: -1 | 1 }
  | { type: 'paletteEnter' }
  | { type: 'paletteComplete' }
  | { type: 'submit' }
  | { type: 'runCommand'; name: string; arg?: string }
  /**
   * A key pressed while the `/config` panel owns the frame. The PANEL decides what it
   * means (see `config/panel-keys`), and the App performs whatever effect comes back —
   * the same split the registry uses for its management keys.
   */
  /** The App opened the panel, with the catalogue it read from the config file. */
  | { type: 'configOpen'; panel: PanelState }
  /** The App opened the model picker, with the active provider it read from the file. */
  | { type: 'modelOpen'; panel: ModelPanelState }
  /** A key for the model picker; the picker decides what it means. */
  | {
      type: 'modelKey'
      key: {
        input?: string
        upArrow?: boolean
        downArrow?: boolean
        return?: boolean
        escape?: boolean
      }
    }
  /** The endpoint answered (or did not): extend the list, or say why not. */
  | { type: 'modelFetched'; result: { ok: boolean; models: string[]; reason?: string } }
  /** The App has performed the pick; clear the intent. */
  | { type: 'modelDone' }
  | {
      type: 'configKey'
      key: {
        input?: string
        upArrow?: boolean
        downArrow?: boolean
        return?: boolean
        escape?: boolean
      }
    }
  /** The App has performed the panel's effect; clear the notice or close. */
  | { type: 'configDone'; close?: boolean }
  /** The live provider catalogue, re-read from the feed after a switch. */
  | { type: 'configLive'; panel: PanelState }
  | { type: 'menuNav'; dir: -1 | 1 }
  | { type: 'menuOpen' }
  | { type: 'menuMove'; dir: -1 | 1 }
  | { type: 'menuPick' }
  | { type: 'closeMenu' }
  | { type: 'layoutMode'; on: boolean }
  | { type: 'layout'; action: LayoutAction }
  | { type: 'layoutFocus'; dir: -1 | 1 }
  | { type: 'layoutGrab' }
  | { type: 'layoutRelease' }
  | { type: 'moveChip'; id: string; dir: -1 | 1 }
  /**
   * Body viewport offset in visual rows, counted from the BOTTOM: 0 is the
   * live tail, larger values look further back. Positive `delta` therefore
   * means "scroll up" — the direction `fitStream` uses (`bottom = total - s`).
   */
  | { type: 'scroll'; delta: number }
  /** The renderer's report of the largest useful offset. */
  | { type: 'setScrollLimit'; max: number }
  /** Jump the body viewport to the oldest (`top`) or newest (`bottom`) row. */
  | { type: 'scrollEdge'; to: 'top' | 'bottom' }
  | { type: 'hydrateLayout'; chipOrder?: string[]; panes?: PaneMeta[] }
  | { type: 'pluginMount'; ui: MountedUI }
  | { type: 'pluginStatus'; uiId: string; lifecycle: PluginLifecycle; pids?: number[] }
  /** One tool server changed state — merged into the list by id. */
  | { type: 'pluginServer'; server: ServerRow }
  /** The whole list, as a fresh read (used on open, and after a mutation). */
  | { type: 'pluginServers'; servers: ServerRow[] }
  /** The plugin files, as a fresh read from the loader — the same rule. */
  | { type: 'pluginFiles'; files: PluginFileRow[] }
  /** A management key: resolve the row under the cursor, or refuse with a reason. */
  | { type: 'pluginManage'; op: 'toggle' | 'remove' | 'reload' }
  /** The App has performed the op (or failed to); clear the intent. */
  | { type: 'pluginOpDone'; notice?: string | null }
  /** `a` — start declaring a server on one line. */
  | { type: 'pluginAddOpen' }
  /** `h` — open the plugin-authoring help, over the registry. */
  | { type: 'pluginHelpOpen' }
  /** Scroll the plugin-help pager by `delta` lines (positive = down). */
  | { type: 'helpScroll'; delta: number }
  | { type: 'pluginAddInput'; ch: string }
  | { type: 'pluginAddBackspace' }
  | { type: 'pluginAddCancel' }
  /** Enter on the line: record the draft, or refuse and keep the text to fix. */
  | { type: 'pluginAddCommit' }
  | { type: 'pluginUnmount'; uiId: string }
  | { type: 'pluginOpen'; uiId: string }
  | { type: 'pluginClose'; uiId: string }
  | { type: 'pluginToggle'; uiId: string }
  | { type: 'registryMove'; dir: -1 | 1 }
  | { type: 'registryEnter' }
  | { type: 'modulesMove'; dir: -1 | 1; count: number }
  | { type: 'modulesToggle'; id: string }
  | { type: 'modulesOpDone'; notice: string | null }
  | { type: 'setModuleOrder'; order: string[] }
  | { type: 'toolsMove'; dir: number; count: number }
  | { type: 'toolsQueryInput'; ch: string }
  | { type: 'toolsQueryBackspace' }
  | { type: 'setToolCount'; count: number }
  | { type: 'setHitl'; hitl: HitlData }
  | { type: 'clearHitl'; id: string }
  | { type: 'thinkToggle' }
  /** ctrl+o — show a tool row's full output, or cap it again. No `index` means
   *  "the last one the band draws". */
  | { type: 'toolToggle'; index?: number }
  /** A click on a block: the App resolved the cell to a block index. */
  | { type: 'blockClick'; index: number }
  /** The App reports which block the band ends at (see `AppState.visibleLast`). */
  | { type: 'setVisibleLast'; index: number }
  /**
   * Open a saved conversation: REPLACE the transcript with `blocks`. Not an
   * append — the blocks on screen belong to the conversation being left.
   */
  | { type: 'restore'; blocks: StreamBlock[]; title?: string }
  /** The App has acted on `resumeRequested`; clear it so it fires once. */
  | { type: 'resumeHandled' }
  /** The App finished reading the session list (with each row's directory scope). */
  | { type: 'sessionsLoaded'; rows: SessionRow[] }
  /** Move the picker's cursor (it may not leave the visible list). */
  | { type: 'sessionCursor'; dir: -1 | 1 }
  /** `a` — include sessions recorded in other directories. */
  | { type: 'sessionsToggleAll' }
  /** Enter: open the row under the cursor (records the id, the App does the I/O). */
  | { type: 'sessionPick' }
  /** Esc: dismiss the picker without opening anything. */
  | { type: 'sessionsClose' }
  /** The App has forgotten the conversation; clear the request so it fires once. */
  | { type: 'newSessionHandled' }
  /** The App has compacted; clear the request so it fires once. */
  | { type: 'compactHandled' }
  | { type: 'thinkScroll'; delta: number }
  | { type: 'thinkEdge'; to: 'home' | 'end' }
  | { type: 'thinkClose' }
  | { type: 'setReasoning'; effort: Reasoning }
  | { type: 'cycleReasoning' }
  /** Quit (ctrl+c, `/quit`, File ▸ Quit). Recorded, then acted on by the App. */
  | { type: 'quit' }
  /** Mirror the App's passive size reading (diagnostics only — see AppState). */
  | { type: 'setTermSize'; columns?: number; rows?: number; viewRows?: number }

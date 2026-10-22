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
} from './model.js'
import { NO_MENU, THINK_EXPAND_LINES, REASONING_LEVELS, nextReasoning } from './model.js'
import type { LayoutAction, LayoutState, PaneMeta } from '../isolated/layout-model.js'
import { initialLayout, layoutReducer } from '../isolated/layout-model.js'
import { commands, filterSlash, parseSlash, slashTarget, completeSlash } from '../slash/index.js'
import type { Command } from '../slash/index.js'
import { filterFiles } from '../input/fileIndex.js'
import type { FileEntry } from '../input/fileIndex.js'
import { menus } from '../shell/menu.js'
import { buildStamp } from '../lib/build-info.js'
import {
  CONFIG_UI,
  MODEL_UI,
  MODULES_UI,
  PLUGIN_HELP_UI,
  PLUGIN_REGISTRY_UI,
  TOOLS_UI,
  registryRows,
} from '../plugin/model.js'
import { panelKey } from '../config/panel-keys.js'
import type { PanelState } from '../config/panel-state.js'
import { modelPanelKey, modelsFetched } from '../config/model-panel.js'
import type { ModelPanelState } from '../config/model-panel.js'
import type {
  MountedUI,
  PluginFileRow,
  PluginLifecycle,
  RegistryRow,
  ServerRow,
} from '../plugin/model.js'
import { parseServerDraft } from '../plugin/server-draft.js'
import type { ServerDraft } from '../plugin/server-draft.js'

/**
 * What the App has been asked to do to the ecosystem. One shape for every case
 * so the App has a single effect and a single "the op is done" signal.
 *
 * `target` is not decoration: a tool server and a plugin FILE are owned by two
 * different things (the hub holds the child processes, the loader holds the
 * imported modules), so the App has to know which owner to hand the verb to. The
 * reducer resolves the row under the cursor and therefore already knows — putting
 * it in the intent keeps the App from having to re-resolve a cursor that may have
 * moved in between.
 */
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
  | { type: 'setHitl'; hitl: HitlData }
  | { type: 'clearHitl'; id: string }
  | { type: 'thinkToggle' }
  /** ctrl+o — show the last tool row's full output, or cap it again. */
  | { type: 'toolToggle' }
  /**
   * Open a saved conversation: REPLACE the transcript with `blocks`. Not an
   * append — the blocks on screen belong to the conversation being left.
   */
  | { type: 'restore'; blocks: StreamBlock[]; title?: string }
  /** The App has acted on `resumeRequested`; clear it so it fires once. */
  | { type: 'resumeHandled' }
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

export const initialMetrics: TopMetrics = {
  model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
  // Mirrors the config default (`config/index.ts` falls back to 'off'); the feed
  // seeds the real value on subscribe, so the chip never lies about the request.
  reasoning: 'off',
  ctxUsed: 0,
  ctxCap: 128_000,
  compactAt: 80,
  mm: true,
  branch: 'desktop-vscode',
  dirty: true,
}

export const defaultChipOrder = ['model', 'reasoning', 'ctx', 'compact', 'mm']

export function initialState(_now = Date.now()): AppState {
  return {
    metrics: initialMetrics,
    agentState: 'idle',
    blocks: [],
    runtimeMs: 0,
    turnStartedAt: null,
    input: '',
    cursor: 0,
    palette: null,
    layout: initialLayout(),
    layoutMode: false,
    layoutFocus: 0,
    layoutGrabbing: false,
    menu: NO_MENU,
    chipOrder: defaultChipOrder,
    scroll: 0,
    scrollLimit: Number.MAX_SAFE_INTEGER,
    plugins: {},
    pluginServers: [],
    pluginFiles: [],
    pluginOp: null,
    pluginNotice: null,
    registryAdd: null,
    overlay: null,
    topbarOn: {},
    configEffect: null,
    modelEffect: null,
    registryCursor: 0,
    modulesCursor: 0,
    modulesNotice: null,
    modulesOp: null,
    moduleOrder: [],
    moduleCount: 0,
    config: null,
    model: null,
    hitl: null,
    thinkView: null,
    thinkStartedAt: null,
    quitRequested: false,
    resumeRequested: null,
    newSessionRequested: false,
    compactRequested: false,
    termSize: {},
    viewRows: 10,
  }
}

/** Derive the floating palette from the buffer's first character; preserve the cursor if unchanged. */
function paletteFor(input: string, prev: PaletteState | null): PaletteState | null {
  if (input.length === 0) return null
  const k = input[0]
  if (k !== '/' && k !== '@') return null
  const kind = k as PaletteKind
  return { kind, cursor: prev?.kind === kind ? prev.cursor : 0 }
}

function moveChip(order: string[], id: string, dir: -1 | 1): string[] {
  const i = order.indexOf(id)
  if (i < 0) return order
  const j = Math.min(Math.max(i + dir, 0), order.length - 1)
  if (i === j) return order
  const next = [...order]
  next[i] = next[j]!
  next[j] = order[i]!
  return next
}

/** Add or update a docked pane (plugin panel UIs mount as panes). */
function upsertPane(panes: PaneMeta[], meta: PaneMeta): PaneMeta[] {
  const exists = panes.some((p) => p.id === meta.id)
  return exists ? panes.map((p) => (p.id === meta.id ? meta : p)) : [...panes, meta]
}

/** Drop a pane from the dock. */
function removePane(panes: PaneMeta[], id: string): PaneMeta[] {
  return panes.filter((p) => p.id !== id)
}

/** Index of the last thinking block, or -1 when the stream has none. */
export function lastThinkingIndex(blocks: StreamBlock[]): number {
  for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]!.kind === 'thinking') return i
  return -1
}

/** Logical line count of a thinking segment — its pager's content size. */
function thinkLines(b: StreamBlock | undefined): number {
  return b?.kind === 'thinking' && b.text ? b.text.split('\n').length : 0
}

/** Largest first-visible-line offset for a segment shown `cap` lines at a time. */
function thinkMaxOffset(blocks: StreamBlock[], index: number): number {
  return Math.max(0, thinkLines(blocks[index]) - THINK_EXPAND_LINES)
}

/** The view a key would act on when none has been opened yet (scroll-first UX). */
function defaultThinkView(state: AppState): ThinkView | null {
  const idx = lastThinkingIndex(state.blocks)
  if (idx < 0) return null
  return { index: idx, focus: false, offset: 0, follow: state.agentState === 'run' }
}

/**
 * A thinking segment is one block, so its wall span is stamped when it settles
 * (the next non-thinking block, or the turn ending). Drives `thought · 4.2s`.
 */
function settleThinking(state: AppState, now: number): AppState {
  if (state.thinkStartedAt === null) return state
  const i = lastThinkingIndex(state.blocks)
  if (i < 0) return { ...state, thinkStartedAt: null }
  const blocks = [...state.blocks]
  const b = blocks[i] as Extract<StreamBlock, { kind: 'thinking' }>
  blocks[i] = { ...b, ms: Math.max(0, now - state.thinkStartedAt) }
  return { ...state, blocks, thinkStartedAt: null }
}

/** Open a mounted UI in its slot: overlay → fullscreen, panel → dock, topbar → show. */
function openUI(state: AppState, uiId: string): AppState {
  const m = state.plugins[uiId]
  if (!m) return state
  switch (m.slot) {
    case 'overlay':
      return { ...state, overlay: uiId }
    case 'panel':
      return {
        ...state,
        layout: {
          ...state.layout,
          panes: upsertPane(state.layout.panes, {
            id: m.uiId,
            title: m.title,
            edge: m.edge ?? 'right',
          }),
        },
      }
    case 'topbar':
      return { ...state, topbarOn: { ...state.topbarOn, [uiId]: true } }
  }
}

/** Close a UI per its slot. */
function closeUI(state: AppState, uiId: string): AppState {
  if (state.overlay === uiId) return { ...state, overlay: null }
  const m = state.plugins[uiId]
  if (!m) return state
  if (m.slot === 'panel')
    return { ...state, layout: { ...state.layout, panes: removePane(state.layout.panes, uiId) } }
  if (m.slot === 'topbar') return { ...state, topbarOn: { ...state.topbarOn, [uiId]: false } }
  return state
}

/** Toggle a UI: close if open, else open in its slot. */
function toggleUI(state: AppState, uiId: string): AppState {
  if (state.overlay === uiId) return { ...state, overlay: null }
  const m = state.plugins[uiId]
  if (!m) return state
  if (m.slot === 'topbar')
    return { ...state, topbarOn: { ...state.topbarOn, [uiId]: !state.topbarOn[uiId] } }
  if (m.slot === 'panel') {
    const exists = state.layout.panes.some((p) => p.id === uiId)
    return {
      ...state,
      layout: {
        ...state.layout,
        panes: exists
          ? removePane(state.layout.panes, uiId)
          : upsertPane(state.layout.panes, { id: uiId, title: m.title, edge: m.edge ?? 'right' }),
      },
    }
  }
  return { ...state, overlay: uiId }
}

function paletteList(state: AppState): (Command | FileEntry)[] {
  if (!state.palette) return []
  // Slash rules live in the slash module: name-part matching keeps the list
  // visible while an argument is typed (`/reasoning high` still lists `reasoning`).
  return state.palette.kind === '/' ? filterSlash(state.input) : filterFiles(state.input.slice(1))
}

/** The registry's cursor list, in the one order both sides render and act on. */
function registryList(state: AppState): RegistryRow[] {
  return registryRows(state.plugins, state.pluginServers, state.pluginFiles)
}

/** How many rows the cursor can reach — the two sections counted as one list. */
function registrySize(state: AppState): number {
  return registryList(state).length
}

/** The row under the cursor, or null when the list is empty. */
function rowAt(state: AppState, cursor: number): RegistryRow | null {
  return registryList(state)[cursor] ?? null
}

/**
 * Keep the cursor on a REAL row after the list under it changed.
 *
 * Removing the last server (or unmounting the last UI) takes rows away, and a
 * cursor left past the end resolves to no row at all — every management key
 * would then refuse silently, which reads as the whole registry having broken.
 */
function withClampedCursor(state: AppState): AppState {
  const registryCursor = Math.min(state.registryCursor, Math.max(registrySize(state) - 1, 0))
  return registryCursor === state.registryCursor ? state : { ...state, registryCursor }
}

/**
 * Enter on the palette. For `/` the slash module decides WHICH command (the typed
 * name wins over the cursor row) and its argument is handed to the handler — so
 * `/reasoning high` switches the level instead of silently doing nothing.
 */
function paletteEnter(state: AppState): AppState {
  const p = state.palette
  if (!p) return state
  const base = { ...state, palette: null }
  if (p.kind === '/') {
    const target = slashTarget(state.input, p.cursor)
    // No match: keep the line so it can be corrected (never silently discard it).
    if (!target) return state
    return runCommand({ ...base, input: '', cursor: 0 }, target.name, parseSlash(state.input)?.arg)
  }
  const list = paletteList(state)
  const item = list[Math.min(p.cursor, Math.max(list.length - 1, 0))]
  if (!item) return { ...base, input: '', cursor: 0 }
  const input = `@${(item as FileEntry).path}`
  return { ...base, input, cursor: input.length }
}

const QUEUED_NOTE = '（已加入运行队列，模型将按优先级一并处理）'

function submit(state: AppState): AppState {
  const prompt = state.input.trim()
  if (!prompt) return state
  const queued = state.agentState === 'run'
  return {
    ...state,
    // A message typed while a turn is running is queued, not dropped: show the
    // prompt plus a queue notice so the user sees it was accepted (web-agent
    // `sendQueue` semantics). Idle submits stay a single user block.
    blocks: [
      ...state.blocks,
      { kind: 'user', text: prompt },
      ...(queued ? [{ kind: 'meta' as const, text: QUEUED_NOTE }] : []),
    ],
    agentState: 'run',
    // First message starts the turn clock; a queued send keeps it running.
    turnStartedAt: state.turnStartedAt ?? Date.now(),
    // A new message retires the previous segment's pager view.
    thinkView: null,
    input: '',
    cursor: 0,
    palette: null,
  }
}

/**
 * Update the reasoning chip. The App watches this value and pushes it to the
 * kernel (`feed.setReasoning`), which persists it and uses it for the next
 * request — so the reducer stays the single owner of the displayed level.
 */
function applyReasoning(state: AppState, effort: Reasoning): AppState {
  if (effort === state.metrics.reasoning) return state
  return { ...state, metrics: { ...state.metrics, reasoning: effort } }
}

/** Append a quiet hint line (no turn state change). */
function withMeta(state: AppState, text: string): AppState {
  return { ...state, blocks: [...state.blocks, { kind: 'meta', text }] }
}

/**
 * `/reasoning [level]` — no argument cycles; an explicit level is applied when it
 * is valid, otherwise a hint lists the options (a typo must never look like the
 * command "did nothing").
 */
function applyReasoningArg(state: AppState, arg?: string): AppState {
  const want = arg?.trim().toLowerCase()
  if (!want) return applyReasoning(state, nextReasoning(state.metrics.reasoning))
  if (!REASONING_LEVELS.includes(want as Reasoning))
    return withMeta(state, `reasoning: 未知等级 "${want}" · 可选 ${REASONING_LEVELS.join(' | ')}`)
  return applyReasoning(state, want as Reasoning)
}

function runCommand(state: AppState, name: string, arg?: string): AppState {
  // `/reasoning [level]` and the menu's `reasoning:<level>` land in one place.
  if (name === 'reasoning') return applyReasoningArg(state, arg)
  if (name.startsWith('reasoning:'))
    return applyReasoningArg(state, name.slice('reasoning:'.length))
  switch (name) {
    case 'new':
      return {
        ...initialState(Date.now()),
        metrics: state.metrics,
        // The App owns the feed, so forgetting the CONVERSATION (not just the
        // transcript) is performed there.
        newSessionRequested: true,
      }
    case 'compact':
      return { ...state, compactRequested: true }
    case 'clear':
      return {
        ...state,
        blocks: [],
        agentState: 'idle',
        runtimeMs: 0,
        turnStartedAt: null,
        thinkView: null,
        thinkStartedAt: null,
      }
    case 'quit':
      // The reducer's weakest possible claim on quitting: reveal the intent.
      // `/quit` and the File ▸ Quit item both land on `runCommand('quit')`, so
      // the request is recorded in exactly one place.
      return { ...state, quitRequested: true }
    case 'help': {
      // A diagnostics header first: which BUILD is running, and what the next
      // request will actually use — the two things that repeatedly looked like
      // bugs while iterating (stale process / reasoning silently off).
      const stamp = buildStamp()
      const header = [
        stamp ? `build ${stamp}` : undefined,
        `model ${state.metrics.model}`,
        `reasoning ${state.metrics.reasoning}`,
        // The size the TUI BELIEVES the terminal is. The row budget, the stream
        // bound and the wrap width all derive from it, so comparing this with the
        // real window is the fastest way to explain a mis-drawn frame.
        state.termSize.rows
          ? `size ${state.termSize.columns ?? '?'}×${state.termSize.rows}`
          : undefined,
      ]
        .filter(Boolean)
        .join(' · ')
      const text = `${header}\n\n${commands.map((c) => `/${c.name} — ${c.desc}`).join('\n')}`
      return {
        ...state,
        agentState: 'done',
        blocks: [...state.blocks, { kind: 'meta', text: 'help' }, { kind: 'text', text }],
      }
    }
    case 'tools':
      // Read-only inventory, so it is a transient overlay like `/plugins` — NOT a
      // docked pane. Docking one here wrote the pane into `layout.json`, which is
      // how the home screen came to open on a tool list: opening a panel is a
      // question, and answering it must not rearrange the user's layout.
      return {
        ...state,
        agentState: 'done',
        overlay: TOOLS_UI,
        palette: null,
        input: '',
        cursor: 0,
      }
    case 'resume':
      // Reading the session files is I/O, so the pure reducer only records the
      // INTENT — the App owns the effect, exactly like `quitRequested`. It also
      // carries an id when one was given (`/resume <id>`).
      return { ...state, resumeRequested: arg?.trim() || true }
    case 'config':
      // Opening the panel needs the CATALOGUE, which lives in the config file — reading
      // it is I/O, so the App does it and hands the panel in (`configOpen`). This case
      // is the RESET: the overlay opens empty until that arrives, which is one frame.
      return { ...state, config: null, overlay: CONFIG_UI, palette: null, input: '', cursor: 0 }
    case 'model':
      // Same split: the ACTIVE PROVIDER lives in the file, so the App reads it and hands
      // the picker in (`modelOpen`). One frame of "no picker" is the cost of purity.
      return { ...state, model: null, overlay: MODEL_UI, palette: null, input: '', cursor: 0 }
    case 'plugins':
      return {
        ...state,
        overlay: PLUGIN_REGISTRY_UI,
        palette: null,
        input: '',
        cursor: 0,
        registryCursor: 0,
      }
    case 'modules':
      // No panel state to carry: the view is read live from the feed (the module
      // set can change while the overlay is open), so there is nothing to hand in
      // and nothing that could go stale. The CURSOR is reset because it indexes
      // a list that may have changed since last time — and the NOTICE because a
      // refusal from the previous visit describes a panel state that no longer
      // exists, so leaving it up would be the panel lying about itself.
      return {
        ...state,
        overlay: MODULES_UI,
        palette: null,
        input: '',
        cursor: 0,
        modulesCursor: 0,
        modulesNotice: null,
      }
    default:
      return state
  }
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'append': {
      const b = action.block
      const blocks = state.blocks
      const last = blocks[blocks.length - 1]
      const now = Date.now()

      // Thinking arrives as per-chunk deltas: merge them into ONE segment block
      // (mirrors the text rule) so the pager/limit math has a single owner.
      // Regression: every chunk used to become its own one-line block.
      if (b.kind === 'thinking') {
        if (last?.kind === 'thinking') {
          const merged: StreamBlock = { kind: 'thinking', text: last.text + b.text }
          return {
            ...state,
            blocks: [...blocks.slice(0, -1), merged],
            thinkStartedAt: state.thinkStartedAt ?? now,
          }
        }
        return { ...state, blocks: [...blocks, b], thinkStartedAt: now }
      }

      // Any non-thinking block closes the open segment and stamps its span.
      const settled = last?.kind === 'thinking' ? settleThinking(state, now) : state

      // Coalesce consecutive text chunks so a streamed answer grows as one
      // wrapping paragraph instead of fragmenting into line-per-token blocks.
      if (b.kind === 'text' && last?.kind === 'text') {
        // …but keep a fence boundary intact. A block ending on a ``` line and
        // the next opening one are two separate boundaries; concatenating them
        // raw fuses them into "``````ts", which the fence reader then sees as
        // neither. A newline is only owed at that seam — a streaming delta must
        // still join with nothing at all.
        const seam = last.text.endsWith('```') && b.text.startsWith('```') ? '\n' : ''
        const merged: StreamBlock = { kind: 'text', text: last.text + seam + b.text }
        return { ...settled, blocks: [...settled.blocks.slice(0, -1), merged] }
      }

      // run → done/err for the same tool name replaces the in-flight row
      // (kernel emits both; without this the stream would show duplicates).
      if (b.kind === 'tool' && (b.status === 'done' || b.status === 'err')) {
        const blocks = settled.blocks
        for (let i = blocks.length - 1; i >= 0; i -= 1) {
          const prev = blocks[i]
          if (prev?.kind === 'tool' && prev.name === b.name && prev.status === 'run') {
            const next = [...blocks]
            next[i] = b
            return { ...settled, blocks: next }
          }
        }
      }

      // A run's closing block settles the runtime ledger: fold its measured
      // active work (model + tools, HITL human waits excluded) and stop the
      // live turn clock. The kernel emits close before `state: done`, so the
      // state handler below sees an already-settled clock — no double count.
      if (b.kind === 'close' && b.stats) {
        return {
          ...settled,
          blocks: [...settled.blocks, b],
          runtimeMs: settled.runtimeMs + Math.max(0, b.stats.durationMs),
          turnStartedAt: null,
        }
      }
      return { ...settled, blocks: [...settled.blocks, b] }
    }
    case 'setAgentState': {
      const s = action.state
      if (s === 'run') {
        // Kernel-side stamp (submit already stamps on the optimistic path).
        return state.turnStartedAt === null
          ? { ...state, agentState: s, turnStartedAt: Date.now() }
          : { ...state, agentState: s }
      }
      if (s === 'done' || s === 'err') {
        // Fallback fold: if the closing block carried no stats (legacy event
        // shape), freeze the ledger on wall time so the clock still stops.
        const folded =
          state.turnStartedAt === null
            ? state
            : {
                ...state,
                runtimeMs: state.runtimeMs + Math.max(0, Date.now() - state.turnStartedAt),
                turnStartedAt: null,
              }
        // A turn can end while its last segment is still thinking (no trailing
        // block) — settle that segment so it renders as a summary with a span.
        return { ...settleThinking(folded, Date.now()), agentState: s }
      }
      return { ...state, agentState: s }
    }
    case 'setMetrics':
      return { ...state, metrics: { ...state.metrics, ...action.metrics } }
    case 'reset':
      return initialState()
    case 'inputChar': {
      const ch = action.ch
      const input = state.input.slice(0, state.cursor) + ch + state.input.slice(state.cursor)
      return {
        ...state,
        input,
        cursor: state.cursor + 1,
        palette: paletteFor(input, state.palette),
      }
    }
    case 'inputBackspace': {
      if (state.cursor === 0) return state
      const input = state.input.slice(0, state.cursor - 1) + state.input.slice(state.cursor)
      return {
        ...state,
        input,
        cursor: state.cursor - 1,
        palette: paletteFor(input, state.palette),
      }
    }
    case 'inputMove': {
      const cursor = Math.min(Math.max(state.cursor + action.dir, 0), state.input.length)
      return { ...state, cursor }
    }
    case 'setInput': {
      const input = action.value
      return { ...state, input, cursor: input.length, palette: paletteFor(input, state.palette) }
    }
    case 'openPalette':
      return { ...state, palette: { kind: action.kind, cursor: 0 } }
    case 'closePalette':
      return { ...state, palette: null, input: '', cursor: 0 }
    case 'paletteMove': {
      if (!state.palette) return state
      const len = paletteList(state).length
      const cursor = Math.min(Math.max(state.palette.cursor + action.dir, 0), Math.max(len - 1, 0))
      return { ...state, palette: { ...state.palette, cursor } }
    }
    case 'paletteEnter':
      return paletteEnter(state)
    case 'paletteComplete': {
      // Tab: complete the selected command into the buffer (without running it)
      // so an argument can be typed after it.
      if (state.palette?.kind !== '/') return state
      const next = completeSlash(state.input, state.palette.cursor)
      if (next === null) return state
      return {
        ...state,
        input: next,
        cursor: next.length,
        palette: paletteFor(next, state.palette),
      }
    }
    case 'submit':
      return submit(state)
    case 'runCommand':
      // The arg MUST be forwarded: `/resume <id>` and `/reasoning high` both
      // read it, and dropping it silently makes the id-taking form a no-op.
      return runCommand(state, action.name, action.arg)
    case 'menuNav': {
      const n = menus.length
      const cur = state.menu.active
      const next =
        cur === null ? (action.dir > 0 ? 0 : n - 1) : Math.min(Math.max(cur + action.dir, 0), n - 1)
      return { ...state, menu: { active: next, open: false, cursor: 0 } }
    }
    case 'menuOpen': {
      if (state.menu.active === null) return state
      return { ...state, menu: { ...state.menu, open: true, cursor: 0 } }
    }
    case 'menuMove': {
      if (state.menu.active === null || !state.menu.open) return state
      const ilen = menus[state.menu.active]!.items.length
      const cursor = Math.min(Math.max(state.menu.cursor + action.dir, 0), Math.max(ilen - 1, 0))
      return { ...state, menu: { ...state.menu, cursor } }
    }
    case 'menuPick': {
      if (state.menu.active === null || !state.menu.open) return state
      const item = menus[state.menu.active]!.items[state.menu.cursor]
      if (!item) return { ...state, menu: NO_MENU }
      const withCmd = item.command ? runCommand(state, item.command) : state
      return { ...withCmd, menu: NO_MENU }
    }
    case 'closeMenu':
      return { ...state, menu: NO_MENU }
    case 'layoutMode':
      return { ...state, layoutMode: action.on, layoutFocus: 0, layoutGrabbing: false }
    case 'layout':
      return { ...state, layout: layoutReducer(state.layout, action.action) }
    case 'layoutFocus': {
      const n = state.chipOrder.length
      const layoutFocus = Math.min(Math.max(state.layoutFocus + action.dir, 0), Math.max(n - 1, 0))
      return { ...state, layoutFocus }
    }
    case 'layoutGrab':
      return state.layoutMode && !state.layoutGrabbing ? { ...state, layoutGrabbing: true } : state
    case 'layoutRelease':
      return { ...state, layoutGrabbing: false }
    case 'moveChip':
      return { ...state, chipOrder: moveChip(state.chipOrder, action.id, action.dir) }
    case 'scroll': {
      // Clamped against the real maximum, so a step ALWAYS moves: an offset past
      // the top would be spent coming back under it instead of revealing a row.
      // Moving past a refusal dismisses the notice (see the registry cases).
      const next = Math.max(0, state.scroll + action.delta)
      return { ...state, scroll: Math.min(next, state.scrollLimit) }
    }
    case 'setScrollLimit': {
      // The content grew or the window resized. Clamp the offset we already hold,
      // and drop a stale limit when the report is looser.
      return { ...state, scrollLimit: action.max, scroll: Math.min(state.scroll, action.max) }
    }
    case 'scrollEdge':
      return { ...state, scroll: action.to === 'bottom' ? 0 : state.scrollLimit }
    case 'hydrateLayout':
      return {
        ...state,
        chipOrder: action.chipOrder ?? state.chipOrder,
        layout: { ...state.layout, panes: action.panes ?? state.layout.panes },
      }
    case 'pluginMount': {
      const ui = action.ui
      const next: AppState = { ...state, plugins: { ...state.plugins, [ui.uiId]: ui } }
      if (ui.slot === 'panel')
        next.layout = {
          ...next.layout,
          panes: upsertPane(next.layout.panes, {
            id: ui.uiId,
            title: ui.title,
            edge: ui.edge ?? 'right',
          }),
        }
      if (ui.slot === 'topbar') next.topbarOn = { ...next.topbarOn, [ui.uiId]: true }
      return next
    }
    case 'pluginStatus': {
      const m = state.plugins[action.uiId]
      if (!m) return state
      return {
        ...state,
        plugins: {
          ...state.plugins,
          [action.uiId]: { ...m, lifecycle: action.lifecycle, pids: action.pids ?? m.pids },
        },
      }
    }
    case 'pluginServer': {
      // Merge by id, preserving list order: a status is an update to a row that
      // already exists, and re-sorting on every transition would make the
      // registry's rows jump around under the cursor.
      const i = state.pluginServers.findIndex((s) => s.id === action.server.id)
      const pluginServers =
        i >= 0
          ? state.pluginServers.map((s, j) => (j === i ? action.server! : s))
          : [...state.pluginServers, action.server]
      return { ...state, pluginServers }
    }
    case 'pluginServers':
      // A fresh read can be SHORTER than what is on screen (a server was just
      // removed), so the cursor is re-clamped to what is actually there.
      return withClampedCursor({ ...state, pluginServers: action.servers })
    case 'pluginFiles':
      // Same rule, and it bites harder here: switching a plugin OFF removes its
      // UI row and adds a file row, so the list changes shape under the cursor
      // every time the key that matters is pressed.
      return withClampedCursor({ ...state, pluginFiles: action.files })
    case 'pluginUnmount': {
      const plugins = { ...state.plugins }
      delete plugins[action.uiId]
      const topbarOn = { ...state.topbarOn }
      delete topbarOn[action.uiId]
      return withClampedCursor({
        ...state,
        plugins,
        topbarOn,
        overlay: state.overlay === action.uiId ? null : state.overlay,
        layout: { ...state.layout, panes: removePane(state.layout.panes, action.uiId) },
      })
    }
    case 'modulesMove':
      // Clamped here rather than at the call site: the reducer owns the cursor,
      // so it is the thing that knows how long the list is. The panel passes the
      // LENGTH rather than the reducer importing the module view.
      return {
        ...state,
        modulesCursor: Math.min(Math.max(state.modulesCursor + action.dir, 0), action.count - 1),
        modulesNotice: null,
      }
    case 'modulesToggle':
      // The intent, recorded for the App to perform — the store is I/O and the
      // reducer is pure, the same rule `pluginOp` and `configEffect` follow.
      return { ...state, modulesOp: { id: action.id } }
    case 'modulesOpDone':
      return { ...state, modulesOp: null, modulesNotice: action.notice }
    case 'setModuleOrder':
      // A shorter list must not leave the cursor past its end — the same
      // re-clamp the scroll window needs when content shrinks.
      return {
        ...state,
        moduleOrder: action.order,
        moduleCount: action.order.length,
        modulesCursor: Math.min(state.modulesCursor, Math.max(action.order.length - 1, 0)),
      }
    case 'pluginOpen':
      return openUI(state, action.uiId)
    case 'pluginClose':
      return closeUI(state, action.uiId)
    case 'pluginToggle':
      return toggleUI(state, action.uiId)
    case 'registryMove': {
      // The cursor walks ONE list that is two sections long, so its bound is the
      // combined length — clamping to the UI plugins alone would strand the
      // cursor above the servers and make every management key unreachable.
      const n = registrySize(state)
      const registryCursor = Math.min(
        Math.max(state.registryCursor + action.dir, 0),
        Math.max(n - 1, 0),
      )
      // Moving past a refusal dismisses it: the notice belongs to the keystroke
      // that produced it, not to the screen.
      return { ...state, registryCursor, pluginNotice: null }
    }
    case 'pluginAddOpen':
      return { ...state, registryAdd: '', pluginNotice: null, pluginOp: null }
    case 'pluginHelpOpen':
      // Its own fullscreen overlay rather than a block inside the registry: the
      // contract plus a runnable skeleton is far longer than a list of rows, and
      // cramming it into the registry would make both unreadable. `esc` closes it
      // like every other overlay — the same rule, not a special one.
      return { ...state, overlay: PLUGIN_HELP_UI }
    case 'pluginAddInput':
      // A keystroke with no line open is not a draft: the router only sends these
      // while the prompt is up, so anything else is a stale dispatch.
      if (state.registryAdd === null) return state
      return { ...state, registryAdd: state.registryAdd + action.ch, pluginNotice: null }
    case 'pluginAddBackspace':
      if (state.registryAdd === null) return state
      return { ...state, registryAdd: state.registryAdd.slice(0, -1) }
    case 'pluginAddCancel':
      return { ...state, registryAdd: null, pluginNotice: null }
    case 'pluginAddCommit': {
      if (state.registryAdd === null) return state
      const parsed = parseServerDraft(state.registryAdd)
      // Refused, and the line STAYS: an incomplete declaration is one keystroke
      // from being complete, and clearing it would discard a pasted command.
      if (!parsed.ok) return { ...state, pluginNotice: parsed.error }
      return {
        ...state,
        registryAdd: null,
        pluginNotice: null,
        pluginOp: { op: 'add', draft: parsed.draft },
      }
    }
    case 'pluginManage': {
      const row = rowAt(state, state.registryCursor)
      if (!row) return { ...state, pluginOp: null, pluginNotice: null }

      if (row.kind === 'ui') {
        // A mounted UI is a FILE that is currently in force, so it has no child
        // process to reload but it does have an off state: `d` unloads it, `r`
        // re-reads the file. Both are the loader's verbs, which is why the intent
        // carries `target: 'ui'` rather than a server id.
        //
        // `x` is refused — removing a UI plugin would mean deleting the user's
        // file, and a registry key that deletes from disk is a key nobody should
        // be one keystroke from. That is the same shape as the config-declared
        // server refusal below, for the same reason.
        if (action.op === 'remove')
          return {
            ...state,
            pluginOp: null,
            pluginNotice: `"${row.ui.plugin}" is a file in your plugin directory — disable it instead (d)`,
          }
        return {
          ...state,
          pluginOp: { op: action.op, target: 'ui', name: row.ui.plugin },
          pluginNotice: null,
        }
      }

      if (row.kind === 'file') {
        // The row that exists BECAUSE the plugin is off. `d` is the only verb
        // with a meaning: it is already off (reload is the same as enable) or
        // already failed (reload is a retry, which IS useful), so both map onto
        // "import it" and are reported as such.
        if (action.op === 'remove')
          return {
            ...state,
            pluginOp: null,
            pluginNotice: `"${row.file.name}" is a file in your plugin directory — there is nothing here to remove`,
          }
        return {
          ...state,
          pluginOp: { op: 'toggle', target: 'ui', name: row.file.name },
          pluginNotice: null,
        }
      }

      if (action.op === 'remove' && row.server.origin === 'config') {
        // Refused, and the refusal is the point: config.json is the user's file,
        // and deleting from here would only come back on the next boot.
        return {
          ...state,
          pluginOp: null,
          pluginNotice: `"${row.server.id}" is declared in your config file — disable it instead`,
        }
      }
      return {
        ...state,
        pluginOp: { op: action.op, target: 'server', id: row.server.id },
        pluginNotice: null,
      }
    }
    case 'pluginOpDone':
      return {
        ...state,
        pluginOp: null,
        pluginNotice: action.notice ?? null,
        // Re-reading happens in the App (it owns the feed), so the op is only
        // cleared here; a stale notice must not survive into the next action.
      }
    case 'registryEnter': {
      const row = rowAt(state, state.registryCursor)
      // Nothing under the cursor: an empty registry. Closing the overlay is the
      // only way out of it that the key can offer.
      if (!row) return { ...state, overlay: null, registryCursor: 0 }
      if (row.kind === 'server') {
        // Resolving the row is what keeps this key honest: asking the UI plugins
        // alone (the old shortcut) would OPEN an unrelated plugin when the cursor
        // sat on a server row. A tool server has no surface to open, and saying so
        // is better than a keypress that appears to do nothing.
        return {
          ...state,
          pluginOp: null,
          pluginNotice: `"${row.server.id}" has no UI to open — d / x / r manage it`,
        }
      }
      if (row.kind === 'file') {
        // The one row where "open" has an obvious reading: it is off, so opening
        // it means loading it. A refused load (it throws again) reports through
        // the same notice channel as every other refusal.
        return {
          ...state,
          pluginOp: { op: 'toggle', target: 'ui', name: row.file.name },
          pluginNotice: null,
        }
      }
      const opened = openUI(state, row.ui.uiId)
      // A picked overlay UI takes over the overlay slot; a panel/topbar UI leaves
      // the registry overlay open, so clear it.
      return opened.overlay === PLUGIN_REGISTRY_UI
        ? { ...opened, overlay: null, registryCursor: 0 }
        : { ...opened, registryCursor: 0 }
    }
    case 'configKey': {
      if (!state.config) return state
      const res = panelKey(state.config, action.key)
      // The effect is the App's to perform; a pure reducer cannot write a file.
      return {
        ...state,
        config: res.state,
        ...(res.effect ? { configEffect: res.effect } : {}),
        ...(res.effect?.kind === 'close' ? { overlay: null, config: null } : {}),
      }
    }
    case 'configOpen':
      return { ...state, config: action.panel }
    case 'modelOpen':
      return { ...state, model: action.panel }
    case 'modelKey': {
      if (!state.model) return state
      const res = modelPanelKey(state.model, action.key)
      // Enter and esc both END the errand — a pick is a decision, not a preview, so the
      // panel closes the same way it does for `close` and the user lands back on the
      // transcript. A key that picks nothing (a cursor move, a keystroke) leaves it open.
      const done = res.effect?.kind === 'pick' || res.effect?.kind === 'close'
      return {
        ...state,
        model: done ? null : res.state,
        // The effect is the App's to perform; a pure reducer cannot write a file.
        ...(res.effect ? { modelEffect: res.effect } : {}),
        ...(done ? { overlay: null } : {}),
      }
    }
    case 'modelFetched':
      // A failure keeps the list it had and reports the reason — see `modelsFetched`.
      return state.model ? { ...state, model: modelsFetched(state.model, action.result) } : state
    case 'modelDone':
      return { ...state, modelEffect: null }
    case 'configDone':
      return {
        ...state,
        configEffect: null,
        ...(action.close ? { overlay: null, config: null } : {}),
      }
    case 'configLive':
      return { ...state, config: action.panel }
    case 'setHitl':
      return { ...state, hitl: action.hitl }
    case 'clearHitl':
      return state.hitl?.id === action.id ? { ...state, hitl: null } : state
    case 'thinkToggle': {
      // Always targets the LAST thinking segment ("最近一段"), so ctrl+e is a
      // single-keystroke affordance with no row-focus concept needed.
      const idx = lastThinkingIndex(state.blocks)
      if (idx < 0) return state
      if (state.thinkView?.focus)
        return { ...state, thinkView: { ...state.thinkView, focus: false } }
      const running = state.agentState === 'run'
      return { ...state, thinkView: { index: idx, focus: true, offset: 0, follow: running } }
    }
    case 'resumeHandled':
      return { ...state, resumeRequested: null }
    case 'newSessionHandled':
      return { ...state, newSessionRequested: false }
    case 'compactHandled':
      return { ...state, compactRequested: false }
    case 'restore': {
      // The whole view state of the old conversation goes with it: scroll
      // offset, an open palette, a pending HITL question and the live turn clock
      // all describe the transcript being replaced. Layout and metrics stay —
      // they describe the workspace and the model, which did not change.
      return {
        ...state,
        blocks: action.blocks,
        agentState: 'done',
        // A restored transcript is settled: the turn frame closes, nothing is
        // streaming, so `fitStream` treats every block as finished.
        thinkView: null,
        thinkStartedAt: null,
        turnStartedAt: null,
        scroll: 0,
        palette: null,
        input: '',
        cursor: 0,
        hitl: null,
      }
    }
    case 'toolToggle': {
      // Always the LAST tool row, mirroring ctrl+e on the thinking segment: the
      // row the user is looking at is the one they just watched finish.
      let idx = -1
      for (let i = state.blocks.length - 1; i >= 0; i--) {
        if (state.blocks[i]!.kind === 'tool') {
          idx = i
          break
        }
      }
      if (idx < 0) return state
      const row = state.blocks[idx]!
      if (row.kind !== 'tool') return state
      const next: StreamBlock = { ...row, expanded: !(row.expanded ?? false) }
      return {
        ...state,
        blocks: [...state.blocks.slice(0, idx), next, ...state.blocks.slice(idx + 1)],
      }
    }
    case 'thinkScroll': {
      const v = state.thinkView ?? defaultThinkView(state)
      if (!v) return state
      const max = thinkMaxOffset(state.blocks, v.index)
      const from = v.follow ? max : v.offset
      const next = Math.min(Math.max(0, from + action.delta), max)
      // Up always detaches from the tail; scrolling back down to the bottom
      // while a run is live re-attaches (tail -f semantics).
      const follow = state.agentState === 'run' && action.delta > 0 && next >= max
      return { ...state, thinkView: { ...v, focus: true, offset: next, follow } }
    }
    case 'thinkEdge': {
      const v = state.thinkView ?? defaultThinkView(state)
      if (!v) return state
      const max = thinkMaxOffset(state.blocks, v.index)
      if (action.to === 'home')
        return { ...state, thinkView: { ...v, focus: true, follow: false, offset: 0 } }
      return {
        ...state,
        thinkView: { ...v, focus: true, offset: max, follow: state.agentState === 'run' },
      }
    }
    case 'thinkClose':
      return state.thinkView ? { ...state, thinkView: { ...state.thinkView, focus: false } } : state
    case 'setReasoning':
      return applyReasoning(state, action.effort)
    case 'cycleReasoning':
      return applyReasoning(state, nextReasoning(state.metrics.reasoning))
    case 'quit':
      return { ...state, quitRequested: true }
    case 'setTermSize': {
      // Only re-render when something actually changed (resize storms re-read
      // the TTY). `viewRows` rides along because the page step for PgUp/PgDn is
      // one viewport, and only the App knows how tall the body band ended up.
      const viewRows = action.viewRows ?? state.viewRows
      return state.termSize.columns === action.columns &&
        state.termSize.rows === action.rows &&
        state.viewRows === viewRows
        ? state
        : {
            ...state,
            termSize: { columns: action.columns, rows: action.rows },
            viewRows,
          }
    }
  }
}

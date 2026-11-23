import type { StreamBlock, PaletteKind, PaletteState, ThinkView, Reasoning } from './model.js'

import { THINK_EXPAND_LINES, REASONING_LEVELS, nextReasoning } from './model.js'

import { commands, filterSlash, parseSlash, slashTarget } from '../slash/index.js'

import type { Command } from '../slash/index.js'

import { filterFiles } from '../input/fileIndex.js'

import type { FileEntry } from '../input/fileIndex.js'

import { buildStamp } from '../lib/build-info.js'

import {
  CONFIG_UI,
  MODEL_UI,
  MODULES_UI,
  PLUGIN_REGISTRY_UI,
  SESSIONS_UI,
  TOOLS_UI,
  registryRows,
} from '../plugin/model.js'

import type { RegistryRow } from '../plugin/model.js'

import { initialState } from './initial.js'

import type { PaneMeta } from '../isolated/layout-model.js'

import type { AppState } from './types.js'

export function paletteFor(input: string, prev: PaletteState | null): PaletteState | null {
  if (input.length === 0) return null
  const k = input[0]
  if (k !== '/' && k !== '@') return null
  const kind = k as PaletteKind
  return { kind, cursor: prev?.kind === kind ? prev.cursor : 0 }
}

export function moveChip(order: string[], id: string, dir: -1 | 1): string[] {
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
export function upsertPane(panes: PaneMeta[], meta: PaneMeta): PaneMeta[] {
  const exists = panes.some((p) => p.id === meta.id)
  return exists ? panes.map((p) => (p.id === meta.id ? meta : p)) : [...panes, meta]
}

/** Drop a pane from the dock. */
export function removePane(panes: PaneMeta[], id: string): PaneMeta[] {
  return panes.filter((p) => p.id !== id)
}

/** Index of the last thinking block, or -1 when the stream has none. */
export function lastThinkingIndex(blocks: StreamBlock[]): number {
  for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]!.kind === 'thinking') return i
  return -1
}

/**
 * Last tool block AT OR BEFORE `at` (inclusive), or -1.
 *
 * `at` is the index of the last block the band actually DRAWS. That is what
 * makes the keyboard agree with the screen: on a long transcript the newest tool
 * call can be below the fold, and a `ctrl+o` that always jumped to the last row
 * in the transcript expanded a card the user could not see, while the one under
 * their eyes ignored the key.
 */
export function toolIndexUpTo(blocks: StreamBlock[], at: number): number {
  for (let i = lastDrawnIndex(blocks, at); i >= 0; i--) {
    if (blocks[i]!.kind === 'tool') return i
  }
  return -1
}

/** Same rule as `toolIndexUpTo`, for reasoning segments. */
export function thinkingIndexUpTo(blocks: StreamBlock[], at: number): number {
  for (let i = lastDrawnIndex(blocks, at); i >= 0; i--) {
    if (blocks[i]!.kind === 'thinking') return i
  }
  return -1
}

/**
 * The newest index the band draws, with "not known yet" treated as "the whole
 * transcript".
 *
 * `visibleLast` is -1 until the App's first frame reports it, and in tests that
 * never render. Reading that literally would make every toggle a no-op BEFORE the
 * first frame — so the unknown case falls back to the pre-existing behaviour
 * ("the last one in the transcript") rather than to nothing.
 */
function lastDrawnIndex(blocks: StreamBlock[], at: number): number {
  return at < 0 ? blocks.length - 1 : Math.min(at, blocks.length - 1)
}

/**
 * Flip one tool card's output window. Returns the fields to merge, so both the
 * key (`toolToggle`) and a click (`blockClick`) go through one rule.
 */
export function toggleTool(
  state: AppState,
  index: number,
): { blocks: StreamBlock[] } | Record<string, never> {
  const row = state.blocks[index]
  if (!row || row.kind !== 'tool') return {}
  const next: StreamBlock = { ...row, expanded: !(row.expanded ?? false) }
  return {
    blocks: [...state.blocks.slice(0, index), next, ...state.blocks.slice(index + 1)],
  }
}

/** Logical line count of a thinking segment — its pager's content size. */
export function thinkLines(b: StreamBlock | undefined): number {
  return b?.kind === 'thinking' && b.text ? b.text.split('\n').length : 0
}

/** Largest first-visible-line offset for a segment shown `cap` lines at a time. */
export function thinkMaxOffset(blocks: StreamBlock[], index: number): number {
  return Math.max(0, thinkLines(blocks[index]) - THINK_EXPAND_LINES)
}

/** The view a key would act on when none has been opened yet (scroll-first UX). */
export function defaultThinkView(state: AppState): ThinkView | null {
  const idx = lastThinkingIndex(state.blocks)
  if (idx < 0) return null
  return { index: idx, focus: false, offset: 0, follow: state.agentState === 'run' }
}

/**
 * A thinking segment is one block, so its wall span is stamped when it settles
 * (the next non-thinking block, or the turn ending). Drives `thought · 4.2s`.
 */
export function settleThinking(state: AppState, now: number): AppState {
  if (state.thinkStartedAt === null) return state
  const i = lastThinkingIndex(state.blocks)
  if (i < 0) return { ...state, thinkStartedAt: null }
  const blocks = [...state.blocks]
  const b = blocks[i] as Extract<StreamBlock, { kind: 'thinking' }>
  blocks[i] = { ...b, ms: Math.max(0, now - state.thinkStartedAt) }
  return { ...state, blocks, thinkStartedAt: null }
}

/** Open a mounted UI in its slot: overlay → fullscreen, panel → dock, topbar → show. */
export function openUI(state: AppState, uiId: string): AppState {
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
export function closeUI(state: AppState, uiId: string): AppState {
  if (state.overlay === uiId) return { ...state, overlay: null }
  const m = state.plugins[uiId]
  if (!m) return state
  if (m.slot === 'panel')
    return { ...state, layout: { ...state.layout, panes: removePane(state.layout.panes, uiId) } }
  if (m.slot === 'topbar') return { ...state, topbarOn: { ...state.topbarOn, [uiId]: false } }
  return state
}

/** Toggle a UI: close if open, else open in its slot. */
export function toggleUI(state: AppState, uiId: string): AppState {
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

export function paletteList(state: AppState): (Command | FileEntry)[] {
  if (!state.palette) return []
  // Slash rules live in the slash module: name-part matching keeps the list
  // visible while an argument is typed (`/reasoning high` still lists `reasoning`).
  return state.palette.kind === '/' ? filterSlash(state.input) : filterFiles(state.input.slice(1))
}

/** The registry's cursor list, in the one order both sides render and act on. */
export function registryList(state: AppState): RegistryRow[] {
  return registryRows(state.plugins, state.pluginServers, state.pluginFiles)
}

/** How many rows the cursor can reach — the two sections counted as one list. */
export function registrySize(state: AppState): number {
  return registryList(state).length
}

/** The row under the cursor, or null when the list is empty. */
export function rowAt(state: AppState, cursor: number): RegistryRow | null {
  return registryList(state)[cursor] ?? null
}

/**
 * Keep the cursor on a REAL row after the list under it changed.
 *
 * Removing the last server (or unmounting the last UI) takes rows away, and a
 * cursor left past the end resolves to no row at all — every management key
 * would then refuse silently, which reads as the whole registry having broken.
 */
export function withClampedCursor(state: AppState): AppState {
  const registryCursor = Math.min(state.registryCursor, Math.max(registrySize(state) - 1, 0))
  return registryCursor === state.registryCursor ? state : { ...state, registryCursor }
}

/**
 * Enter on the palette. For `/` the slash module decides WHICH command (the typed
 * name wins over the cursor row) and its argument is handed to the handler — so
 * `/reasoning high` switches the level instead of silently doing nothing.
 */
export function paletteEnter(state: AppState): AppState {
  const p = state.palette
  if (!p) return state
  const base = { ...state, palette: null }
  if (p.kind === '/') {
    const target = slashTarget(state.input, p.cursor)
    const parsed = parseSlash(state.input)
    // No match: `runCommand` answers with an explicit "unknown command" line and
    // clears the line. Keeping the palette open on `(no matches)` made Enter a
    // key that visibly did nothing — the one outcome a command line must never
    // produce. A bare `/` has no name to report, so it keeps the line for editing.
    if (!target) {
      if (!parsed?.name) return state
      return runCommand({ ...base, input: '', cursor: 0 }, parsed.name, parsed.arg)
    }
    return runCommand({ ...base, input: '', cursor: 0 }, target.name, parsed?.arg)
  }
  const list = paletteList(state)
  const item = list[Math.min(p.cursor, Math.max(list.length - 1, 0))]
  if (!item) return { ...base, input: '', cursor: 0 }
  const input = `@${(item as FileEntry).path}`
  return { ...base, input, cursor: input.length }
}

const QUEUED_NOTE = '（已加入运行队列，模型将按优先级一并处理）'

export function submit(state: AppState): AppState {
  const prompt = state.input.trim()
  if (!prompt) return state
  // A `/…` line is a command even when the palette is closed (esc, then enter).
  // Letting it fall through to the model was the same silent no-op in reverse:
  // `/clear` typed after closing the dropdown became a chat message.
  const parsed = parseSlash(prompt)
  if (parsed)
    return runCommand({ ...state, palette: null, input: '', cursor: 0 }, parsed.name, parsed.arg)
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
export function applyReasoning(state: AppState, effort: Reasoning): AppState {
  if (effort === state.metrics.reasoning) return state
  return { ...state, metrics: { ...state.metrics, reasoning: effort } }
}

/** Append a quiet hint line (no turn state change). */
export function withMeta(state: AppState, text: string): AppState {
  return { ...state, blocks: [...state.blocks, { kind: 'meta', text }] }
}

/**
 * `/reasoning [level]` — no argument cycles; an explicit level is applied when it
 * is valid, otherwise a hint lists the options (a typo must never look like the
 * command "did nothing").
 */
export function applyReasoningArg(state: AppState, arg?: string): AppState {
  const want = arg?.trim().toLowerCase()
  if (!want) return applyReasoning(state, nextReasoning(state.metrics.reasoning))
  if (!REASONING_LEVELS.includes(want as Reasoning))
    return withMeta(state, `reasoning: 未知等级 "${want}" · 可选 ${REASONING_LEVELS.join(' | ')}`)
  return applyReasoning(state, want as Reasoning)
}

export function runCommand(state: AppState, name: string, arg?: string): AppState {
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
        // Clearing the viewport is not the end of an in-flight turn: keep the
        // running state so the status bar and live edge do not claim it stopped.
        agentState: state.agentState === 'run' ? 'run' : 'idle',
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
      // One meta line per command, NOT one text block: body text is drawn with the
      // configured paragraph leading (1.5 by default), so a 15-line list became
      // 29 rows of half-empty transcript. Meta lines are tight by design and the
      // header stays a text block so it keeps the turn rail.
      return {
        ...state,
        // An informational command typed mid-turn must not claim the turn is
        // over: the status chip would say `done` while tokens are still
        // arriving. Only a settled conversation is marked settled.
        agentState: state.agentState === 'run' ? 'run' : 'done',
        blocks: [
          ...state.blocks,
          { kind: 'text', text: header },
          ...commands.map((c): StreamBlock => ({
            kind: 'meta',
            // The shortcut rides with the command: `ctrl+n` is advertised
            // nowhere else, and an unadvertised binding is one nobody finds.
            text: `/${c.name} — ${c.desc}${c.kb ? ` · ${c.kb.toLowerCase()}` : ''}`,
          })),
        ],
      }
    }
    case 'tools':
      // Read-only inventory, so it is a transient overlay like `/plugins` — NOT a
      // docked pane. Docking one here wrote the pane into `layout.json`, which is
      // how the home screen came to open on a tool list: opening a panel is a
      // question, and answering it must not rearrange the user's layout.
      return {
        ...state,
        agentState: state.agentState === 'run' ? 'run' : 'done',
        overlay: TOOLS_UI,
        toolsQuery: '',
        toolsCursor: 0,
        palette: null,
        input: '',
        cursor: 0,
      }
    case 'resume': {
      // Reading the session files is I/O, so the pure reducer only records the
      // INTENT — the App owns the effect, exactly like `quitRequested`.
      //
      // With an id the intent is "open this one" (`/resume <id>`), and the CLI
      // has no list to show. WITHOUT one it opens the picker, because the old
      // behaviour — printing UUIDs into the transcript and asking the user to
      // type one back — is not a selection at all: nothing on that list was
      // reachable by a key.
      //
      // REFUSED mid-turn. Events carry no session id (`feed/mapper.ts`), so a
      // conversation adopted while another run streams would receive that run's
      // tokens: the restored transcript would flicker with somebody else's
      // answer. Refusing is cheaper than tagging every event, and the user can
      // stop the turn first.
      if (state.agentState === 'run') {
        return {
          ...state,
          palette: null,
          input: '',
          cursor: 0,
          blocks: [
            ...state.blocks,
            { kind: 'meta', text: 'resume is unavailable while a turn is running — stop it first' },
          ],
        }
      }
      const id = arg?.trim()
      if (id) return { ...state, resumeRequested: id }
      return {
        ...state,
        overlay: SESSIONS_UI,
        sessionPicker: { rows: [], cursor: 0, showAll: false, loading: true },
        resumeRequested: true,
        palette: null,
        input: '',
        cursor: 0,
      }
    }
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
      // A command line that names nothing must say so. Silently returning the
      // same state made `/noluch` indistinguishable from a key that was never
      // delivered — and left the palette open on `(no matches)`.
      return withMeta(state, `unknown command /${name} · /help lists them`)
  }
}

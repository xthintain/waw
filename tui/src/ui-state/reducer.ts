import type {
  AgentState,
  StreamBlock,
  TopMetrics,
  PaletteKind,
  PaletteState,
  MenuState,
} from './model.js'
import { NO_MENU } from './model.js'
import type { LayoutAction, LayoutState, PaneMeta } from '../isolated/layout-model.js'
import { dock, initialLayout, layoutReducer } from '../isolated/layout-model.js'
import { commands, filterCommands } from '../input/commands.js'
import type { Command } from '../input/commands.js'
import { filterFiles } from '../input/fileIndex.js'
import type { FileEntry } from '../input/fileIndex.js'
import { menus } from '../shell/menu.js'

export interface AppState {
  metrics: TopMetrics
  agentState: AgentState
  blocks: StreamBlock[]
  startedAt: number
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
  | { type: 'submit' }
  | { type: 'runCommand'; name: string }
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
  | { type: 'scroll'; dir: -1 | 1 }
  | { type: 'hydrateLayout'; chipOrder?: string[]; panes?: PaneMeta[] }

export const initialMetrics: TopMetrics = {
  model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
  reasoning: 'medium',
  ctxUsed: 6_000,
  ctxCap: 128_000,
  compactAt: 80,
  mm: true,
  branch: 'desktop-vscode',
  dirty: true,
}

export const defaultChipOrder = ['model', 'reasoning', 'ctx', 'compact', 'mm']

export function initialState(now = Date.now()): AppState {
  return {
    metrics: initialMetrics,
    agentState: 'idle',
    blocks: [],
    startedAt: now,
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

function paletteList(state: AppState): (Command | FileEntry)[] {
  if (!state.palette) return []
  const q = state.input.slice(1)
  return state.palette.kind === '/' ? filterCommands(q) : filterFiles(q)
}

function paletteEnter(state: AppState): AppState {
  const p = state.palette
  if (!p) return state
  const list = paletteList(state)
  const item = list[Math.min(p.cursor, Math.max(list.length - 1, 0))]
  const base = { ...state, palette: null }
  if (!item) return { ...base, input: '', cursor: 0 }
  if (p.kind === '/') return runCommand({ ...base, input: '', cursor: 0 }, (item as Command).name)
  const input = `@${(item as FileEntry).path}`
  return { ...base, input, cursor: input.length }
}

function submit(state: AppState): AppState {
  const prompt = state.input.trim()
  if (!prompt) return state
  return {
    ...state,
    blocks: [...state.blocks, { kind: 'user', text: prompt }],
    agentState: 'run',
    input: '',
    cursor: 0,
    palette: null,
  }
}

function runCommand(state: AppState, name: string): AppState {
  switch (name) {
    case 'new':
      return { ...initialState(Date.now()), metrics: state.metrics }
    case 'clear':
      return { ...state, blocks: [], agentState: 'idle' }
    case 'help': {
      const text = commands.map((c) => `/${c.name} — ${c.desc}`).join('\n')
      return {
        ...state,
        agentState: 'done',
        blocks: [...state.blocks, { kind: 'meta', text: 'help' }, { kind: 'text', text }],
      }
    }
    case 'tools': {
      const exists = state.layout.panes.some((p) => p.id === 'tools')
      const panes = exists
        ? dock(state.layout.panes, 'tools', 'right')
        : [...state.layout.panes, { id: 'tools', title: 'tools', edge: 'right' } as PaneMeta]
      return { ...state, agentState: 'done', layout: { ...state.layout, panes, selected: 'tools' } }
    }
    case 'resume':
      return {
        ...state,
        agentState: 'done',
        blocks: [
          ...state.blocks,
          { kind: 'meta', text: 'recent sessions' },
          { kind: 'text', text: '(sessions — wired to service, backend pending)' },
        ],
      }
    default:
      return state
  }
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'append':
      return { ...state, blocks: [...state.blocks, action.block] }
    case 'setAgentState':
      return { ...state, agentState: action.state }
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
    case 'submit':
      return submit(state)
    case 'runCommand':
      return runCommand(state, action.name)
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
    case 'scroll':
      return { ...state, scroll: Math.max(0, state.scroll + action.dir) }
    case 'hydrateLayout':
      return {
        ...state,
        chipOrder: action.chipOrder ?? state.chipOrder,
        layout: { ...state.layout, panes: action.panes ?? state.layout.panes },
      }
  }
}

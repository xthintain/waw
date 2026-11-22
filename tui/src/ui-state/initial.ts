import type { TopMetrics } from './model.js'

import { NO_MENU } from './model.js'

import { initialLayout } from '../isolated/layout-model.js'

import type { AppState } from './types.js'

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
    // Nothing drawn yet: "no block on screen" is -1, so a toggle before the first
    // frame is a no-op rather than acting on block 0.
    visibleLast: -1,
    plugins: {},
    pluginServers: [],
    pluginFiles: [],
    pluginOp: null,
    pluginNotice: null,
    registryAdd: null,
    overlay: null,
    helpOffset: 0,
    sessionPicker: null,
    topbarOn: {},
    configEffect: null,
    modelEffect: null,
    registryCursor: 0,
    modulesCursor: 0,
    modulesNotice: null,
    modulesOp: null,
    moduleOrder: [],
    moduleCount: 0,
    toolsQuery: '',
    toolsCursor: 0,
    toolCount: 0,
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

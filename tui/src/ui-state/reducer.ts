import type { StreamBlock } from './model.js'

import { NO_MENU, nextReasoning } from './model.js'

import { layoutReducer } from '../isolated/layout-model.js'

import { completeSlash } from '../slash/index.js'

import { menus } from '../shell/menu.js'

import { PLUGIN_HELP_UI, PLUGIN_REGISTRY_UI, SESSIONS_UI } from '../plugin/model.js'

import {
  clampSessionCursor,
  orderSessions,
  pickedSession,
  visibleSessions,
} from './session-picker.js'

import { panelKey } from '../config/panel-keys.js'

import { modelPanelKey, modelsFetched } from '../config/model-panel.js'

import { parseServerDraft } from '../plugin/server-draft.js'

import type { AppAction, AppState } from './types.js'

import { initialState } from './initial.js'

import {
  applyReasoning,
  thinkingIndexUpTo,
  toggleTool,
  toolIndexUpTo,
  closeUI,
  defaultThinkView,
  moveChip,
  openUI,
  paletteEnter,
  paletteFor,
  paletteList,
  registrySize,
  removePane,
  rowAt,
  runCommand,
  settleThinking,
  submit,
  thinkMaxOffset,
  toggleUI,
  upsertPane,
  withClampedCursor,
} from './helpers.js'

export type { AppAction, AppState, PluginOp } from './types.js'
export { defaultChipOrder, initialMetrics, initialState } from './initial.js'
export { lastThinkingIndex } from './helpers.js'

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
    case 'toolsMove':
      return {
        ...state,
        toolsCursor: Math.max(0, Math.min(state.toolsCursor + action.dir, action.count - 1)),
      }
    case 'toolsQueryInput':
      // A new query is a new list: keeping the old offset would land the cursor
      // somewhere arbitrary in it.
      return { ...state, toolsQuery: state.toolsQuery + action.ch, toolsCursor: 0 }
    case 'toolsQueryBackspace':
      return {
        ...state,
        toolsQuery: [...state.toolsQuery].slice(0, -1).join(''),
        toolsCursor: 0,
      }
    case 'setToolCount':
      return {
        ...state,
        toolCount: action.count,
        toolsCursor: Math.min(state.toolsCursor, Math.max(action.count - 1, 0)),
      }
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
      // The help is a PAGE of the registry, not a sibling it replaces: `h` opened
      // it from a row, so esc must put the user back on that row rather than
      // dropping them out of `/plugins` entirely.
      if (action.uiId === PLUGIN_HELP_UI) return { ...state, overlay: PLUGIN_REGISTRY_UI }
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
      return { ...state, overlay: PLUGIN_HELP_UI, helpOffset: 0 }
    case 'helpScroll':
      // Clamped to 0 here; the UPPER bound needs the wrapped line count, which
      // only the renderer knows, so the pane clamps that side as it draws.
      return { ...state, helpOffset: Math.max(0, state.helpOffset + action.delta) }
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
      // The last segment the BAND DRAWS, not the last in the transcript: on a
      // long conversation the newest one may be below the fold, and expanding it
      // would move nothing the user can see while the hint on screen sat there
      // doing nothing. (`visibleLast` is reported by the App from `fitStream`;
      // -1 means nothing is drawn, so `thinkingIndexUpTo` walks from the top and
      // the toggle degrades to the old behaviour.)
      if (state.thinkView?.focus)
        return { ...state, thinkView: { ...state.thinkView, focus: false } }
      const idx = thinkingIndexUpTo(state.blocks, state.visibleLast)
      if (idx < 0) return state
      const running = state.agentState === 'run'
      return { ...state, thinkView: { index: idx, focus: true, offset: 0, follow: running } }
    }
    case 'blockClick': {
      const row = state.blocks[action.index]
      if (!row) return state
      // A click on a tool card means what `ctrl+o` means on that card. Reasoning
      // windows are a PAGER (it owns the navigation keys), so a click opens one
      // only when it is not already open — tapping inside it must not close the
      // surface the user is reading.
      if (row.kind === 'tool') return { ...state, ...toggleTool(state, action.index) }
      if (row.kind === 'thinking') {
        if (state.thinkView?.index === action.index && state.thinkView.focus) return state
        const running = state.agentState === 'run'
        return {
          ...state,
          thinkView: { index: action.index, focus: true, offset: 0, follow: running },
        }
      }
      return state
    }
    case 'setVisibleLast': {
      if (state.visibleLast === action.index) return state
      return { ...state, visibleLast: action.index }
    }
    case 'resumeHandled':
      return { ...state, resumeRequested: null }
    case 'sessionsLoaded': {
      const p = state.sessionPicker
      if (!p) return state
      // Order ONCE, here: the cursor indexes this array for the rest of the
      // picker's life, and a render-time sort would let the highlight drift
      // from what Enter opens.
      const next = {
        rows: orderSessions(action.rows),
        cursor: 0,
        showAll: p.showAll,
        loading: false,
      }
      return { ...state, sessionPicker: { ...next, cursor: clampSessionCursor(next) } }
    }
    case 'sessionCursor': {
      const p = state.sessionPicker
      if (!p) return state
      const last = Math.max(visibleSessions(p).length - 1, 0)
      const cursor = Math.min(Math.max(p.cursor + action.dir, 0), last)
      return cursor === p.cursor ? state : { ...state, sessionPicker: { ...p, cursor } }
    }
    case 'sessionsToggleAll': {
      const p = state.sessionPicker
      if (!p) return state
      const next = { ...p, showAll: !p.showAll }
      // Turning `other` OFF can leave the cursor past the new end; turning it on
      // never invalidates an index.
      return { ...state, sessionPicker: { ...next, cursor: clampSessionCursor(next) } }
    }
    case 'sessionPick': {
      const p = state.sessionPicker
      if (!p) return state
      // Enter while the list is still loading (or with nothing under the
      // cursor) is a NO-OP: closing here would silently drop the read the user
      // asked for, and there is nothing to open. Esc is the way out.
      if (p.loading) return state
      const row = pickedSession(p)
      if (!row) return state
      // Enter must re-check the busy state, not only the command path: a
      // background wake can start a run while the list is on screen, and
      // `restore` would then claim 'done' under a live turn.
      if (state.agentState === 'run') return state
      // The picker closes and the ID goes out as the SAME intent `/resume <id>`
      // records, so the App has one restore path, not two.
      return {
        ...state,
        overlay: state.overlay === SESSIONS_UI ? null : state.overlay,
        sessionPicker: null,
        resumeRequested: row.id,
      }
    }
    case 'sessionsClose':
      return {
        ...state,
        overlay: state.overlay === SESSIONS_UI ? null : state.overlay,
        sessionPicker: null,
      }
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
        // A restored transcript is settled — unless something is actually
        // running: a background wake can start a turn while a resume read is in
        // flight, and claiming 'done' would let its tokens through the guard.
        agentState: state.agentState === 'run' ? 'run' : 'done',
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
        // The picker's list describes the conversation set, not this
        // transcript; a restore means a pick already happened. BOTH halves go:
        // clearing only the picker left `overlay === '__sessions__'` with
        // nothing to draw — a fullscreen blank surface whose keys all no-op.
        overlay: state.overlay === SESSIONS_UI ? null : state.overlay,
        sessionPicker: null,
      }
    }
    case 'toolToggle': {
      // An explicit index wins (a click); otherwise the last tool row the band
      // DRAWS. "Last in the transcript" was the old rule, and it silently acted on
      // a card below the fold — the row under the cursor ignored ctrl+o while an
      // off-screen one opened.
      const idx = action.index ?? toolIndexUpTo(state.blocks, state.visibleLast)
      if (idx < 0) return state
      return { ...state, ...toggleTool(state, idx) }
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

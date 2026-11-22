import { describe, expect, it } from 'vitest'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import { MODEL_UI, PLUGIN_REGISTRY_UI, SESSIONS_UI, TOOLS_UI } from '../src/plugin/model.js'
import { THINK_EXPAND_LINES, THINK_PAGE_LINES } from '../src/ui-state/model.js'
import type { SessionRow, StreamBlock } from '../src/ui-state/model.js'
import type { MountedUI } from '../src/plugin/model.js'
import { openModelPanel } from '../src/config/model-panel.js'
import type { ProviderEntry } from '../src/config/provider-choices.js'

/** A provider the panel can be opened on — its model is the row in force. */
const providerEntry = (over: Partial<ProviderEntry> = {}): ProviderEntry => ({
  id: 'deepseek',
  label: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1',
  wireFormat: 'openai_chat',
  model: 'deepseek-chat',
  ...over,
})

const ui = (over: Partial<MountedUI> = {}): MountedUI => ({
  uiId: 'defect.scan',
  plugin: 'defect',
  title: 'scan · defect',
  slot: 'overlay',
  lifecycle: 'active',
  pids: [4213, 4214],
  ...over,
})

/** Type a line character by character (the palette opens on the leading `/`). */
const typed = (
  text: string,
  base: ReturnType<typeof initialState> = initialState(),
): ReturnType<typeof initialState> =>
  [...text].reduce((s, ch) => appReducer(s, { type: 'inputChar', ch }), base)

describe('appReducer', () => {
  it('append pushes a block', () => {
    const s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'hi' } })
    expect(s.blocks).toHaveLength(1)
    expect(s.blocks[0]).toMatchObject({ kind: 'text', text: 'hi' })
  })

  it('append coalesces consecutive text chunks into one growing paragraph', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'hello' } })
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: ' world' } })
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: '!' } })
    expect(s.blocks).toHaveLength(1)
    expect(s.blocks[0]).toMatchObject({ kind: 'text', text: 'hello world!' })
  })

  it('append does not coalesce across a non-text boundary (tool/thinking)', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'hello' } })
    s = appReducer(s, { type: 'append', block: { kind: 'tool', name: 'x', status: 'run' } })
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: 'there' } })
    expect(s.blocks).toHaveLength(3)
    expect(s.blocks[0]).toMatchObject({ text: 'hello' })
    expect(s.blocks[2]).toMatchObject({ text: 'there' })
  })

  it('append replaces tool run with matching done (parallel tools stay distinct)', () => {
    let s = appReducer(initialState(), {
      type: 'append',
      block: { kind: 'tool', name: 'misc::echo', status: 'run', intent: 'a' },
    })
    s = appReducer(s, {
      type: 'append',
      block: { kind: 'tool', name: 'misc::calc', status: 'run', intent: 'b' },
    })
    s = appReducer(s, {
      type: 'append',
      block: { kind: 'tool', name: 'misc::echo', status: 'done', intent: 'a', output: 'hi' },
    })
    s = appReducer(s, {
      type: 'append',
      block: { kind: 'tool', name: 'misc::calc', status: 'done', intent: 'b', output: '1' },
    })
    expect(s.blocks).toHaveLength(2)
    expect(s.blocks[0]).toMatchObject({
      kind: 'tool',
      name: 'misc::echo',
      status: 'done',
      output: 'hi',
    })
    expect(s.blocks[1]).toMatchObject({
      kind: 'tool',
      name: 'misc::calc',
      status: 'done',
      output: '1',
    })
  })

  it('setAgentState updates the pill', () => {
    const s = appReducer(initialState(), { type: 'setAgentState', state: 'run' })
    expect(s.agentState).toBe('run')
  })

  it('setMetrics merges partial', () => {
    const s = appReducer(initialState(), {
      type: 'setMetrics',
      metrics: { ctxUsed: 96_000, reasoning: 'high' },
    })
    expect(s.metrics.ctxUsed).toBe(96_000)
    expect(s.metrics.reasoning).toBe('high')
    expect(s.metrics.model).toBe('deepseek-ai/DeepSeek-V4-Flash-0731') // unchanged
  })

  it('reset returns to initial empty', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'x' } })
    s = appReducer(s, { type: 'reset' })
    expect(s.blocks).toHaveLength(0)
    expect(s.agentState).toBe('idle')
  })
})

describe('appReducer — input', () => {
  it('typed / opens the command palette and tracks the filter in the buffer', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '/' })
    expect(s.palette).toEqual({ kind: '/', cursor: 0 })
    s = appReducer(s, { type: 'inputChar', ch: 'c' })
    expect(s.input).toBe('/c')
    expect(s.palette).toEqual({ kind: '/', cursor: 0 })
  })

  it('typed @ opens the file palette', () => {
    const s = appReducer(initialState(), { type: 'inputChar', ch: '@' })
    expect(s.palette).toEqual({ kind: '@', cursor: 0 })
  })

  it('backspace removes the marker and closes the palette', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '/' })
    s = appReducer(s, { type: 'inputBackspace' })
    expect(s.input).toBe('')
    expect(s.palette).toBeNull()
  })

  it('submit appends a user block and clears the buffer', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'deploy the app' })
    s = appReducer(s, { type: 'submit' })
    expect(s.blocks).toHaveLength(1)
    expect(s.blocks[0]).toMatchObject({ kind: 'user', text: 'deploy the app' })
    expect(s.input).toBe('')
    expect(s.agentState).toBe('run')
  })

  it('submit with an empty buffer is a no-op', () => {
    const s = appReducer(initialState(), { type: 'submit' })
    expect(s.blocks).toHaveLength(0)
  })

  it('a submit while a turn is running appends the queued-note meta block', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'first' })
    s = appReducer(s, { type: 'submit' })
    // agentState is now 'run'; sending again queues the message instead of
    // dropping it (regression: the second prompt was silently lost).
    s = appReducer({ ...s, input: 'second' }, { type: 'submit' })
    expect(s.blocks).toHaveLength(3)
    expect(s.blocks[1]).toMatchObject({ kind: 'user', text: 'second' })
    expect(s.blocks[2]).toMatchObject({ kind: 'meta' })
    expect(s.blocks[2]).toMatchObject({ text: expect.stringContaining('已加入运行队列') })
    expect(s.agentState).toBe('run')
  })
})

describe('appReducer — runtime ledger (active work only)', () => {
  it('does not count before any conversation', () => {
    const s = initialState()
    expect(s.runtimeMs).toBe(0)
    expect(s.turnStartedAt).toBeNull()
  })

  it('stamps the turn clock on submit and keeps it on queued sends', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'hi' })
    s = appReducer(s, { type: 'submit' })
    const t1 = s.turnStartedAt
    expect(typeof t1).toBe('number')
    // A queued mid-run send keeps the same turn clock (same conversation).
    s = appReducer({ ...s, input: 'again' }, { type: 'submit' })
    expect(s.turnStartedAt).toBe(t1)
  })

  it('folds close stats into the ledger and freezes the clock', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'hi' })
    s = appReducer(s, { type: 'submit' })
    s = appReducer(s, {
      type: 'append',
      block: { kind: 'close', stats: { durationMs: 2100, llmMs: 1400, toolMs: 700, toolCount: 1 } },
    })
    expect(s.runtimeMs).toBe(2100)
    expect(s.turnStartedAt).toBeNull()
    // The next run accumulates on top of the first (same conversation).
    s = appReducer({ ...s, input: 'again' }, { type: 'submit' })
    s = appReducer(s, {
      type: 'append',
      block: { kind: 'close', stats: { durationMs: 900, llmMs: 900, toolMs: 0, toolCount: 0 } },
    })
    expect(s.runtimeMs).toBe(3000)
  })

  it('setAgentState done folds wall time when the close carried no stats', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'hi' })
    s = appReducer(s, { type: 'submit' })
    // Simulate a turn started 5s ago (legacy close without stats).
    s = { ...s, turnStartedAt: Date.now() - 5000 }
    s = appReducer(s, { type: 'setAgentState', state: 'done' })
    expect(s.turnStartedAt).toBeNull()
    expect(s.runtimeMs).toBeGreaterThanOrEqual(4900)
  })

  it('clear and new reset the ledger', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'hi' })
    s = appReducer(s, { type: 'submit' })
    expect(s.turnStartedAt).not.toBeNull()
    const cleared = appReducer(s, { type: 'runCommand', name: 'clear' })
    expect(cleared.runtimeMs).toBe(0)
    expect(cleared.turnStartedAt).toBeNull()
    const fresh = appReducer(s, { type: 'runCommand', name: 'new' })
    expect(fresh.runtimeMs).toBe(0)
    expect(fresh.turnStartedAt).toBeNull()
  })
})

describe('appReducer — thinking segment (merge · span · pager)', () => {
  const think = (text: string): StreamBlock => ({ kind: 'thinking', text })
  const long = (n: number): string => Array.from({ length: n }, (_, i) => `line-${i}`).join('\n')

  it('merges consecutive thinking deltas into ONE segment block', () => {
    let s = initialState()
    for (const t of ['看日志：', '端口 8080 被占。', '下一步查进程。'])
      s = appReducer(s, { type: 'append', block: think(t) })
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: '答案' } })
    // Regression: every delta used to become its own one-row block.
    expect(s.blocks.filter((b) => b.kind === 'thinking')).toHaveLength(1)
    expect(s.blocks[0]).toMatchObject({
      kind: 'thinking',
      text: '看日志：端口 8080 被占。下一步查进程。',
    })
  })

  it('stamps the segment span when the next block arrives', () => {
    let s = appReducer(initialState(), { type: 'append', block: think('思考') })
    expect(typeof s.thinkStartedAt).toBe('number')
    s = { ...s, thinkStartedAt: Date.now() - 4200 }
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: '答案' } })
    expect((s.blocks[0] as { ms?: number }).ms).toBeGreaterThanOrEqual(4100)
    expect(s.thinkStartedAt).toBeNull()
  })

  it('stamps the span when the turn ends while thinking is still last', () => {
    let s = appReducer(initialState(), { type: 'append', block: think('思考') })
    s = { ...s, thinkStartedAt: Date.now() - 900 }
    s = appReducer(s, { type: 'setAgentState', state: 'done' })
    expect((s.blocks[0] as { ms?: number }).ms).toBeGreaterThanOrEqual(800)
  })

  it('ctrl+e opens the LAST segment and toggles back to the summary', () => {
    let s = initialState()
    s = appReducer(s, { type: 'append', block: think('a') })
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: 'x' } })
    s = appReducer(s, { type: 'append', block: think('b') })
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: 'y' } })
    s = appReducer(s, { type: 'thinkToggle' })
    expect(s.thinkView).toMatchObject({ index: 2, focus: true })
    s = appReducer(s, { type: 'thinkToggle' })
    expect(s.thinkView?.focus).toBe(false)
  })

  it('scrolling up detaches the tail; scrolling to the bottom re-attaches', () => {
    let s: ReturnType<typeof initialState> = { ...initialState(), agentState: 'run' }
    s = appReducer(s, { type: 'append', block: think(long(40)) })
    const max = 40 - THINK_EXPAND_LINES
    s = appReducer(s, { type: 'thinkScroll', delta: -1 })
    expect(s.thinkView).toMatchObject({ focus: true, follow: false, offset: max - 1 })
    s = appReducer(s, { type: 'thinkEdge', to: 'home' })
    expect(s.thinkView?.offset).toBe(0)
    s = appReducer(s, { type: 'thinkEdge', to: 'end' })
    expect(s.thinkView).toMatchObject({ offset: max, follow: true })
    // Down from a detached state walks back toward the tail.
    s = appReducer(s, { type: 'thinkScroll', delta: -THINK_PAGE_LINES })
    expect(s.thinkView?.follow).toBe(false)
    s = appReducer(s, { type: 'thinkScroll', delta: THINK_PAGE_LINES })
    expect(s.thinkView?.follow).toBe(true)
  })

  it('a new submit retires the pager view', () => {
    let s = initialState()
    s = appReducer(s, { type: 'append', block: think('a') })
    s = appReducer(s, { type: 'append', block: { kind: 'close' } })
    s = appReducer(s, { type: 'thinkToggle' })
    expect(s.thinkView?.focus).toBe(true)
    s = appReducer({ ...s, input: 'hi' }, { type: 'submit' })
    expect(s.thinkView).toBeNull()
  })

  it('thinking ops are no-ops without a segment', () => {
    const s = initialState()
    expect(appReducer(s, { type: 'thinkToggle' })).toBe(s)
    expect(appReducer(s, { type: 'thinkScroll', delta: 1 })).toBe(s)
    expect(appReducer(s, { type: 'thinkEdge', to: 'home' })).toBe(s)
  })
})

describe('appReducer — reasoning effort switch', () => {
  it('cycles off → low → medium → high → off', () => {
    let s = initialState()
    expect(s.metrics.reasoning).toBe('off')
    for (const expected of ['low', 'medium', 'high', 'off']) {
      s = appReducer(s, { type: 'cycleReasoning' })
      expect(s.metrics.reasoning).toBe(expected)
    }
  })

  it('setReasoning takes an explicit level and ignores a no-op', () => {
    const s = appReducer(initialState(), { type: 'setReasoning', effort: 'high' })
    expect(s.metrics.reasoning).toBe('high')
    // Same level again: the state object is untouched (nothing to sync).
    expect(appReducer(s, { type: 'setReasoning', effort: 'high' })).toBe(s)
  })

  it('the /reasoning command cycles, and reasoning:<level> sets a level', () => {
    let s = appReducer(initialState(), { type: 'runCommand', name: 'reasoning' })
    expect(s.metrics.reasoning).toBe('low')
    s = appReducer(s, { type: 'runCommand', name: 'reasoning:high' })
    expect(s.metrics.reasoning).toBe('high')
    // An unknown level must not corrupt the chip — it explains itself instead.
    const bad = appReducer(s, { type: 'runCommand', name: 'reasoning:ultra' })
    expect(bad.metrics.reasoning).toBe('high')
    const hint = bad.blocks[bad.blocks.length - 1]
    expect(hint).toMatchObject({ kind: 'meta' })
    expect(hint && hint.kind === 'meta' ? hint.text : '').toContain('ultra')
  })

  it('/reasoning <level> (typed with an argument) switches, and cycles without one', () => {
    // Type `/reasoning high` and press enter: the argument must survive the pick.
    let s = typed('/reasoning high')
    expect(s.palette).toMatchObject({ kind: '/' })
    s = appReducer(s, { type: 'paletteEnter' })
    expect(s.metrics.reasoning).toBe('high')
    expect(s.input).toBe('')
    expect(s.palette).toBeNull()

    s = appReducer(typed('/reasoning medium', s), { type: 'paletteEnter' })
    expect(s.metrics.reasoning).toBe('medium')

    // No argument → cycle on from the current level (medium → high).
    s = appReducer(typed('/reasoning', s), { type: 'paletteEnter' })
    expect(s.metrics.reasoning).toBe('high')
  })

  it('tab completes the selected command without running it', () => {
    let s = typed('/rea')
    expect(s.palette?.cursor).toBe(0)
    s = appReducer(s, { type: 'paletteComplete' })
    // The buffer now holds the full command plus the argument slot, and the
    // command has NOT run yet (the level is untouched).
    expect(s.input).toBe('/reasoning ')
    expect(s.cursor).toBe('/reasoning '.length)
    expect(s.metrics.reasoning).toBe('off')
    // …and the palette keeps listing it while the argument is typed.
    s = appReducer(s, { type: 'inputChar', ch: 'h' })
    s = appReducer(s, { type: 'inputChar', ch: 'i' })
    s = appReducer(s, { type: 'inputChar', ch: 'g' })
    s = appReducer(s, { type: 'inputChar', ch: 'h' })
    expect(s.palette).toMatchObject({ kind: '/' })
    s = appReducer(s, { type: 'paletteEnter' })
    expect(s.metrics.reasoning).toBe('high')
  })

  it('an unknown slash line says so instead of doing nothing', () => {
    const s = typed('/nope')
    expect(s.palette).toMatchObject({ kind: '/' })
    const after = appReducer(s, { type: 'paletteEnter' })
    expect(after.palette).toBeNull()
    expect(after.input).toBe('')
    const last = after.blocks.at(-1)
    expect(last?.kind).toBe('meta')
    expect(last?.kind === 'meta' ? last.text : '').toContain('unknown command /nope')
  })

  it('the Agent menu items drive the same switch', () => {
    let s = initialState()
    // Walk the menu bar to Agent (null → File → Session → Tools → Agent).
    for (let i = 0; i < 4; i++) s = appReducer(s, { type: 'menuNav', dir: 1 })
    expect(s.menu.active).toBe(3)
    s = appReducer(s, { type: 'menuOpen' })
    // Items: New session, off, none, minimal, low, medium, high, xhigh, max.
    // 走到「high」= 从 New session 起移动 6 次。
    for (let i = 0; i < 6; i++) s = appReducer(s, { type: 'menuMove', dir: 1 })
    s = appReducer(s, { type: 'menuPick' })
    expect(s.metrics.reasoning).toBe('high')
    expect(s.menu.open).toBe(false)
  })
})

describe('appReducer — quit', () => {
  it('is not requested until something asks for it', () => {
    expect(initialState().quitRequested).toBe(false)
  })

  it('/quit typed into the palette records the request (the App then exits)', () => {
    let s = typed('/quit')
    expect(s.palette).toMatchObject({ kind: '/' })
    s = appReducer(s, { type: 'paletteEnter' })
    expect(s.quitRequested).toBe(true)
    // The command runs like any other: the buffer and palette are cleared.
    expect(s.input).toBe('')
    expect(s.palette).toBeNull()
  })

  it('the ctrl+c action records the same request from any mode', () => {
    const deep = { ...initialState(), layoutMode: true, layoutGrabbing: true }
    expect(appReducer(deep, { type: 'quit' }).quitRequested).toBe(true)
  })

  it('File ▸ Quit is the third entry and routes through the same command', () => {
    let s = appReducer(initialState(), { type: 'menuNav', dir: 1 }) // null → File
    expect(s.menu.active).toBe(0)
    s = appReducer(s, { type: 'menuOpen' })
    s = appReducer(s, { type: 'menuMove', dir: 1 }) // New session → Resume session
    s = appReducer(s, { type: 'menuMove', dir: 1 }) // Resume session → Quit
    s = appReducer(s, { type: 'menuPick' })
    expect(s.quitRequested).toBe(true)
    expect(s.menu.open).toBe(false)
  })

  it('a fresh session clears a pending request (a stale quit cannot fire later)', () => {
    const asked = appReducer(initialState(), { type: 'quit' })
    expect(asked.quitRequested).toBe(true)
    expect(appReducer(asked, { type: 'runCommand', name: 'new' }).quitRequested).toBe(false)
  })
})

describe('appReducer — terminal size mirror', () => {
  it('records the reading and ignores an unchanged one (resize storms)', () => {
    const s = appReducer(initialState(), { type: 'setTermSize', columns: 135, rows: 33 })
    expect(s.termSize).toEqual({ columns: 135, rows: 33 })
    expect(appReducer(s, { type: 'setTermSize', columns: 135, rows: 33 })).toBe(s)
    expect(appReducer(s, { type: 'setTermSize', columns: 120, rows: 33 }).termSize.columns).toBe(
      120,
    )
  })

  it('/help reports it beside the build stamp (layout diagnostics)', () => {
    let s = appReducer(initialState(), { type: 'setTermSize', columns: 135, rows: 33 })
    s = appReducer(s, { type: 'runCommand', name: 'help' })
    const first = s.blocks.find((b) => b.kind === 'text')
    expect(first && first.kind === 'text' ? first.text : '').toContain('size 135×33')
  })
})

describe('appReducer — body viewport', () => {
  it('scroll adds a delta, counted up from the live tail, and never goes negative', () => {
    let s = initialState()
    s = appReducer(s, { type: 'scroll', delta: 5 })
    expect(s.scroll).toBe(5)
    s = appReducer(s, { type: 'scroll', delta: -2 })
    expect(s.scroll).toBe(3)
    // Back at the tail it stays put: the offset cannot go below 0.
    s = appReducer(s, { type: 'scroll', delta: -99 })
    expect(s.scroll).toBe(0)
  })

  it('scrollEdge jumps to the oldest row (clamped where it is drawn) or the tail', () => {
    let s = appReducer(initialState(), { type: 'scrollEdge', to: 'top' })
    // `fitStream` clamps the sentinel to the real maximum.
    expect(s.scroll).toBe(Number.MAX_SAFE_INTEGER)
    s = appReducer(s, { type: 'scrollEdge', to: 'bottom' })
    expect(s.scroll).toBe(0)
  })

  it('records the viewport height so PgUp/PgDn can page by one screen', () => {
    const s = appReducer(initialState(), {
      type: 'setTermSize',
      columns: 120,
      rows: 30,
      viewRows: 24,
    })
    expect(s.viewRows).toBe(24)
    expect(s.termSize).toEqual({ columns: 120, rows: 30 })
  })
})

describe('appReducer — palette pick', () => {
  it('paletteEnter on / runs the focused command (clear)', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '/' })
    s = appReducer(s, { type: 'inputChar', ch: 'c' }) // filter 'c' → 'clear'
    s = appReducer(s, { type: 'paletteEnter' })
    expect(s.palette).toBeNull()
    expect(s.input).toBe('')
    expect(s.blocks).toHaveLength(0) // clear empties viewport
  })

  it('paletteEnter on @ inserts the file reference into the buffer', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '@' })
    s = appReducer(s, { type: 'setInput', value: '@llm' })
    s = appReducer(s, { type: 'paletteEnter' })
    expect(s.palette).toBeNull()
    expect(s.input.startsWith('@')).toBe(true)
    expect(s.input.length).toBeGreaterThan(1)
    expect(s.cursor).toBe(s.input.length)
  })

  it('paletteMove navigates the list', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '/' })
    s = appReducer(s, { type: 'inputChar', ch: 'r' }) // 'r' → resume
    s = appReducer(s, { type: 'paletteMove', dir: 1 })
    expect(s.palette?.cursor).toBe(1)
  })
})

describe('appReducer — commands', () => {
  it('/new resets to a fresh session', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'x' } })
    s = appReducer(s, { type: 'runCommand', name: 'new' })
    expect(s.blocks).toHaveLength(0)
    expect(s.agentState).toBe('idle')
    expect(s.metrics.model).toBe('deepseek-ai/DeepSeek-V4-Flash-0731')
  })

  it('/clear empties the viewport and returns the agent to idle', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'x' } })
    s = appReducer(s, { type: 'runCommand', name: 'clear' })
    expect(s.blocks).toHaveLength(0)
    expect(s.agentState).toBe('idle')
  })

  it('/resume records the request for the App to act on', () => {
    // The reducer is pure: reading session files is I/O, so it only records the
    // intent (bare = list, or an id to open). The App performs it — see
    // resume-app.test.tsx for the behaviour.
    const bare = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    expect(bare.resumeRequested).toBe(true)
    const withId = appReducer(initialState(), {
      type: 'runCommand',
      name: 'resume',
      arg: 'abc-123',
    })
    expect(withId.resumeRequested).toBe('abc-123')
  })

  it('clears the resume request once it has been handled', () => {
    const asked = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    const done = appReducer(asked, { type: 'resumeHandled' })
    expect(done.resumeRequested).toBeNull()
  })

  it('bare /resume opens the picker instead of printing ids into the transcript', () => {
    // The old shape appended a `recent sessions` block whose only affordance was
    // typing a UUID back. The picker is a surface with a cursor.
    const s = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    expect(s.overlay).toBe(SESSIONS_UI)
    expect(s.sessionPicker).toEqual({ rows: [], cursor: 0, showAll: false, loading: true })
    expect(s.blocks).toEqual([])
    expect(s.input).toBe('')
  })

  it('refuses to resume mid-turn, because events carry no session id', () => {
    // Feed events are not tagged with their conversation, so adopting another
    // transcript while one run streams would let its tokens land in the new one.
    let s = appReducer(initialState(), { type: 'setAgentState', state: 'run' })
    s = appReducer(s, { type: 'runCommand', name: 'resume' })
    expect(s.overlay).toBeNull()
    expect(s.sessionPicker).toBeNull()
    expect(s.blocks.at(-1)).toMatchObject({ kind: 'meta' })
    expect(JSON.stringify(s.blocks.at(-1))).toContain('unavailable while a turn is running')
  })

  it('the picker orders current → unknown → other, newest first inside a group', () => {
    const rows: SessionRow[] = [
      { id: 'o1', title: 'other', updatedAt: 9000, workspaceRoot: '/b', scope: 'other' },
      { id: 'u1', title: 'unknown', updatedAt: 100, workspaceRoot: '', scope: 'unknown' },
      { id: 'c1', title: 'old-current', updatedAt: 10, workspaceRoot: '/a', scope: 'current' },
      { id: 'c2', title: 'new-current', updatedAt: 20, workspaceRoot: '/a', scope: 'current' },
    ]
    let s = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    s = appReducer(s, { type: 'sessionsLoaded', rows })
    expect(s.sessionPicker?.rows.map((r) => r.id)).toEqual(['c2', 'c1', 'u1', 'o1'])
    expect(s.sessionPicker?.loading).toBe(false)
  })

  it('the cursor cannot leave the visible list, and `a` reveals the rest', () => {
    const rows: SessionRow[] = [
      { id: 'c1', title: 'mine', updatedAt: 2, workspaceRoot: '/a', scope: 'current' },
      { id: 'o1', title: 'theirs', updatedAt: 1, workspaceRoot: '/b', scope: 'other' },
    ]
    let s = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    s = appReducer(s, { type: 'sessionsLoaded', rows })
    // `other` is hidden, so down has nowhere to go.
    s = appReducer(s, { type: 'sessionCursor', dir: 1 })
    expect(s.sessionPicker?.cursor).toBe(0)
    s = appReducer(s, { type: 'sessionsToggleAll' })
    expect(s.sessionPicker?.showAll).toBe(true)
    s = appReducer(s, { type: 'sessionCursor', dir: 1 })
    expect(s.sessionPicker?.cursor).toBe(1)
    // Toggling back off must not leave the cursor past the end.
    s = appReducer(s, { type: 'sessionsToggleAll' })
    expect(s.sessionPicker?.cursor).toBe(0)
  })

  it('enter records the picked id and closes the picker', () => {
    const rows: SessionRow[] = [
      { id: 'c1', title: 'mine', updatedAt: 2, workspaceRoot: '/a', scope: 'current' },
    ]
    let s = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    s = appReducer(s, { type: 'sessionsLoaded', rows })
    s = appReducer(s, { type: 'sessionPick' })
    expect(s.resumeRequested).toBe('c1')
    expect(s.overlay).toBeNull()
    expect(s.sessionPicker).toBeNull()
  })

  it('esc closes the picker without opening anything', () => {
    let s = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    s = appReducer(s, { type: 'sessionsClose' })
    expect(s.overlay).toBeNull()
    expect(s.sessionPicker).toBeNull()
    expect(s.resumeRequested).toBe(true)
  })

  it('enter while the list is still loading does nothing', () => {
    // Closing here would drop the read the user asked for and open nothing;
    // Esc is the way out.
    const s = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    expect(appReducer(s, { type: 'sessionPick' })).toBe(s)
  })

  it('enter is refused while a turn is running, even with a row under the cursor', () => {
    const rows: SessionRow[] = [
      { id: 'c1', title: 'mine', updatedAt: 2, workspaceRoot: '/a', scope: 'current' },
    ]
    let s = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    s = appReducer(s, { type: 'sessionsLoaded', rows })
    s = appReducer(s, { type: 'setAgentState', state: 'run' })
    const picked = appReducer(s, { type: 'sessionPick' })
    expect(picked).toBe(s)
  })

  it('restore closes BOTH halves of the picker', () => {
    // Clearing only `sessionPicker` left `overlay === '__sessions__'` with no
    // body to draw: a blank fullscreen surface whose keys all no-op.
    let s = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    s = appReducer(s, { type: 'restore', blocks: [] })
    expect(s.overlay).toBeNull()
    expect(s.sessionPicker).toBeNull()
  })

  it('/tools opens the inventory overlay and leaves the layout alone', () => {
    // It used to dock a right pane, which persisted to layout.json — so the next
    // launch opened on a tool list instead of the welcome card. A slash command
    // answers a question; it must not rearrange the screen.
    const s = appReducer(initialState(), { type: 'runCommand', name: 'tools' })
    expect(s.overlay).toBe(TOOLS_UI)
    expect(s.layout.panes).toEqual([])
  })

  it('/help inserts a help block', () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'help' })
    expect(s.blocks.some((b) => b.kind === 'text')).toBe(true)
  })

  it('/help and /tools typed mid-turn do not claim the turn finished', () => {
    const running = { ...initialState(), agentState: 'run' as const }
    expect(appReducer(running, { type: 'runCommand', name: 'help' }).agentState).toBe('run')
    expect(appReducer(running, { type: 'runCommand', name: 'tools' }).agentState).toBe('run')
  })

  it('/help leads with the running build + effective request settings', () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'help' })
    const text = s.blocks.find((b) => b.kind === 'text')
    const body = text && text.kind === 'text' ? text.text : ''
    // The two things that kept looking like bugs during iteration: a stale
    // process, and reasoning silently off.
    expect(body).toContain('model ')
    expect(body).toContain('reasoning off')
    expect(body).toMatch(/build \d\d-\d\d \d\d:\d\d/)
    // The command list is one meta line each (no paragraph leading between them).
    const listed = s.blocks
      .filter((b) => b.kind === 'meta')
      .map((b) => (b.kind === 'meta' ? b.text : ''))
      .join('\n')
    expect(listed).toContain('/reasoning')
    expect(listed).toContain('/quit')
  })
})

describe('appReducer — layout interaction', () => {
  it('ctrl+l mode on then layoutFocus/moveChip reorders chips', () => {
    let s = appReducer(initialState(), { type: 'layoutMode', on: true })
    s = appReducer(s, { type: 'layoutFocus', dir: 1 })
    expect(s.layoutFocus).toBe(1)
    s = appReducer(s, { type: 'layoutGrab' })
    expect(s.layoutGrabbing).toBe(true)
    s = appReducer(s, { type: 'moveChip', id: s.chipOrder[1]!, dir: -1 })
    // moved the 2nd chip one slot earlier
    expect(s.chipOrder[0]).not.toBe('model')
    s = appReducer(s, { type: 'layoutRelease' })
    expect(s.layoutGrabbing).toBe(false)
  })

  it('layoutGrab requires layout mode', () => {
    const s = appReducer(initialState(), { type: 'layoutGrab' })
    expect(s.layoutGrabbing).toBe(false)
  })
})

describe('appReducer — menu', () => {
  it('menuNav focuses a top menu and menuOpen opens it', () => {
    let s = appReducer(initialState(), { type: 'menuNav', dir: 1 })
    expect(s.menu.active).toBe(0)
    s = appReducer(s, { type: 'menuOpen' })
    expect(s.menu.open).toBe(true)
    expect(s.menu.cursor).toBe(0)
  })

  it('menuPick runs the focused item command and closes the menu', () => {
    let s = appReducer(initialState(), { type: 'menuNav', dir: 1 })
    s = appReducer(s, { type: 'menuOpen' })
    s = appReducer(s, { type: 'menuPick' }) // first File item: New session → new
    expect(s.menu.active).toBeNull()
    expect(s.menu.open).toBe(false)
    expect(s.blocks).toHaveLength(0)
  })
})

describe('appReducer — plugin mount/status/unmount', () => {
  it('pluginMount of a panel docks a pane', () => {
    const s = appReducer(initialState(), {
      type: 'pluginMount',
      ui: ui({ uiId: 'defect.inbox', slot: 'panel', edge: 'right', title: 'defect · inbox' }),
    })
    expect(s.plugins['defect.inbox']?.slot).toBe('panel')
    expect(s.layout.panes).toContainEqual({
      id: 'defect.inbox',
      title: 'defect · inbox',
      edge: 'right',
    })
  })

  it('pluginMount of a topbar shows the widget by default (overlay stays closed)', () => {
    const s = appReducer(initialState(), {
      type: 'pluginMount',
      ui: ui({ uiId: 'defect.watch', slot: 'topbar' }),
    })
    expect(s.topbarOn['defect.watch']).toBe(true)
    expect(s.overlay).toBeNull()
  })

  it('pluginStatus updates lifecycle and pids', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'pluginStatus', uiId: 'defect.scan', lifecycle: 'done', pids: [] })
    expect(s.plugins['defect.scan']?.lifecycle).toBe('done')
    expect(s.plugins['defect.scan']?.pids).toEqual([])
  })

  it('pluginUnmount removes the plugin, its pane, and closes an open overlay', () => {
    let s = appReducer(initialState(), {
      type: 'pluginMount',
      ui: ui({ uiId: 'defect.inbox', slot: 'panel', edge: 'right' }),
    })
    s = appReducer(s, { type: 'pluginOpen', uiId: 'defect.inbox' }) // dock selects
    s = appReducer(s, { type: 'pluginUnmount', uiId: 'defect.inbox' })
    expect(s.plugins['defect.inbox']).toBeUndefined()
    expect(s.layout.panes.some((p) => p.id === 'defect.inbox')).toBe(false)
    expect(s.overlay).toBeNull()
  })
})

describe('appReducer — plugin open/close/toggle', () => {
  it('pluginOpen on an overlay sets overlay; pluginClose clears it', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'pluginOpen', uiId: 'defect.scan' })
    expect(s.overlay).toBe('defect.scan')
    s = appReducer(s, { type: 'pluginClose', uiId: 'defect.scan' })
    expect(s.overlay).toBeNull()
  })

  it('pluginToggle opens then closes an overlay', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'pluginToggle', uiId: 'defect.scan' })
    expect(s.overlay).toBe('defect.scan')
    s = appReducer(s, { type: 'pluginToggle', uiId: 'defect.scan' })
    expect(s.overlay).toBeNull()
  })

  it('pluginToggle on a topbar flips the visibility', () => {
    let s = appReducer(initialState(), {
      type: 'pluginMount',
      ui: ui({ uiId: 'defect.watch', slot: 'topbar' }),
    })
    expect(s.topbarOn['defect.watch']).toBe(true)
    s = appReducer(s, { type: 'pluginToggle', uiId: 'defect.watch' })
    expect(s.topbarOn['defect.watch']).toBe(false)
  })

  it('pluginToggle with no plugin is a no-op', () => {
    const s = appReducer(initialState(), { type: 'pluginToggle', uiId: 'nope' })
    expect(s.overlay).toBeNull()
    expect(s.plugins['nope']).toBeUndefined()
  })
})

describe('appReducer — hitl', () => {
  it('initialState has no pending hitl', () => {
    const s = initialState()
    expect(s.hitl).toBeNull()
  })

  it('setHitl records the question', () => {
    const s = appReducer(initialState(), {
      type: 'setHitl',
      hitl: { id: 'q1', prompt: 'approve?', suggest: 'yes' },
    })
    expect(s.hitl).toEqual({ id: 'q1', prompt: 'approve?', suggest: 'yes' })
  })

  it('clearHitl clears only the matching pending question', () => {
    let s = appReducer(initialState(), {
      type: 'setHitl',
      hitl: { id: 'q1', prompt: 'approve?' },
    })
    s = appReducer(s, { type: 'clearHitl', id: 'other' })
    expect(s.hitl).toEqual({ id: 'q1', prompt: 'approve?', suggest: undefined })
    s = appReducer(s, { type: 'clearHitl', id: 'q1' })
    expect(s.hitl).toBeNull()
  })

  it('clearHitl with no pending question is a no-op', () => {
    const s = appReducer(initialState(), { type: 'clearHitl', id: 'q1' })
    expect(s.hitl).toBeNull()
  })
})

describe('appReducer — /plugins registry', () => {
  it('/plugins opens the registry overlay', () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'plugins' })
    expect(s.overlay).toBe(PLUGIN_REGISTRY_UI)
  })

  it('registryEnter opens the focused UI and closes the registry', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'runCommand', name: 'plugins' })
    s = appReducer(s, { type: 'registryEnter' })
    expect(s.overlay).toBe('defect.scan')
    expect(s.overlay).not.toBe(PLUGIN_REGISTRY_UI)
  })

  it('registryMove navigates and clamps', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'runCommand', name: 'plugins' })
    s = appReducer(s, { type: 'registryMove', dir: 1 })
    expect(s.registryCursor).toBe(0) // only one plugin, clamped
  })
})

describe('/model closes itself once a pick is made', () => {
  const panel = () => openModelPanel(providerEntry())
  const opened = () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'model' })
    return appReducer(s, { type: 'modelOpen', panel: panel() })
  }

  it('opens the overlay and hands the panel in', () => {
    const s = opened()
    expect(s.overlay).toBe(MODEL_UI)
    expect(s.model).not.toBeNull()
  })

  it('a pick CLOSES the overlay — the user does not press esc to get back', () => {
    // Choosing a model is the whole errand. Leaving the panel open makes the user press
    // esc to return to the transcript they were reading, and the pick has already been
    // recorded by then — the extra key does nothing but undo the errand.
    let s = opened()
    if (!s.model) throw new Error('panel missing')
    s = appReducer(s, { type: 'modelKey', key: { input: 'z' } })
    const res = appReducer(s, { type: 'modelKey', key: { return: true } })
    expect(res.modelEffect).toEqual({ kind: 'pick', model: 'z' })
    expect(res.overlay).toBeNull()
    expect(res.model).toBeNull()
  })

  it('esc still closes, and records no pick', () => {
    const res = appReducer(opened(), { type: 'modelKey', key: { escape: true } })
    expect(res.modelEffect).toEqual({ kind: 'close' })
    expect(res.overlay).toBeNull()
    expect(res.model).toBeNull()
  })

  it('a key that picks nothing leaves the panel open', () => {
    // Moving the cursor or typing is not a decision; only enter and esc leave.
    const res = appReducer(opened(), { type: 'modelKey', key: { downArrow: true } })
    expect(res.overlay).toBe(MODEL_UI)
    expect(res.model).not.toBeNull()
  })
})

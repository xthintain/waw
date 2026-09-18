/**
 * Flipping a module from `/modules`.
 *
 * The panel used to be a READOUT: it drew the set and nothing in it could be
 * changed. The cursor, the toggle and the refusal notice are what turn it into a
 * control surface, and each has a way of being subtly wrong that a screenshot
 * would not catch:
 *
 *   · the cursor could move without the ORDER moving with it — the row under the
 *     highlight and the row a toggle addresses are two different lists, and only
 *     an assertion that they agree catches a drift between them;
 *   · the key could be matched on `text` rather than `input`, which binds it to a
 *     ctrl combo and leaves the advertised key doing nothing (`text` carries the
 *     letter of a CTRL COMBO — see keys.ts);
 *   · a refusal could be swallowed, which looks exactly like a broken key.
 */
import { describe, expect, it } from 'vitest'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import { keyToActions } from '../src/input/keys.js'
import { MODULES_UI } from '../src/plugin/model.js'
import type { AppState } from '../src/ui-state/reducer.js'
import type { KeyEvent } from '../src/input/keys.js'

/** The panel open on a three-row set, with the cursor where asked. */
function open(order: string[], cursor = 0): AppState {
  const s: AppState = {
    ...initialState(),
    overlay: MODULES_UI,
    moduleOrder: order,
    moduleCount: order.length,
  }
  return { ...s, modulesCursor: cursor }
}

const key = (over: Partial<KeyEvent>): KeyEvent => over as KeyEvent

const run = (s: AppState, k: Partial<KeyEvent>): AppState =>
  keyToActions(key(k), s).reduce(appReducer, s)

const ORDER = ['llm', 'compaction', 'markdown']

describe('the cursor walks the module list', () => {
  it('moves down and up, and stops at both ends', () => {
    expect(run(open(ORDER), { downArrow: true }).modulesCursor).toBe(1)
    expect(run(open(ORDER, 1), { upArrow: true }).modulesCursor).toBe(0)
    // Clamped, not wrapped: wrapping past the end of a list this short reads as
    // the key having done nothing.
    expect(run(open(ORDER, 2), { downArrow: true }).modulesCursor).toBe(2)
    expect(run(open(ORDER, 0), { upArrow: true }).modulesCursor).toBe(0)
  })
})

describe('enter toggles the row under the cursor', () => {
  it('asks for the module the cursor is actually on', () => {
    // The whole point of this assertion: `moduleOrder[cursor]` is what the PANEL
    // highlights and what the toggle addresses. If those came from two lists the
    // user would flip a different module than the one they were looking at.
    const acts = keyToActions(key({ return: true }), open(ORDER, 1))
    expect(acts).toEqual([{ type: 'modulesToggle', id: 'compaction' }])
  })

  it('takes space as well, because there is nothing else to do on a row', () => {
    // Matched on `input`, not `text` — space is a bare keypress, and `text` is
    // reserved for ctrl combos, so reading the wrong field makes this key dead.
    const acts = keyToActions(key({ input: ' ' }), open(ORDER, 2))
    expect(acts).toEqual([{ type: 'modulesToggle', id: 'markdown' }])
  })

  it('does nothing on an empty set rather than asking for `undefined`', () => {
    expect(keyToActions(key({ return: true }), open([]))).toEqual([])
  })
})

describe('a refusal is shown, not swallowed', () => {
  it('keeps the reason the manager gave', () => {
    const done = appReducer(open(ORDER), {
      type: 'modulesOpDone',
      notice: 'compaction is needed by conversation',
    })
    expect(done.modulesNotice).toBe('compaction is needed by conversation')
  })

  it('clears the previous notice when a new toggle succeeds', () => {
    const refused = appReducer(open(ORDER), { type: 'modulesOpDone', notice: 'nope' })
    const ok = appReducer(refused, { type: 'modulesOpDone', notice: null })
    expect(ok.modulesNotice).toBeNull()
  })

  it('drops a stale notice when the panel is reopened', () => {
    // Otherwise the refusal from a module the user turned off five minutes ago is
    // still sitting there, describing a panel state that no longer exists.
    //
    // Opened through `runCommand`, which is the path `/modules` actually takes:
    // the reset lives in the slash resolver, so a test that dispatched a bare
    // panel action would be exercising a route no key reaches.
    const refused = appReducer(open(ORDER), { type: 'modulesOpDone', notice: 'nope' })
    const reopened = appReducer(
      { ...refused, overlay: null },
      { type: 'runCommand', name: 'modules' },
    )
    expect(reopened.overlay).toBe(MODULES_UI)
    expect(reopened.modulesNotice).toBeNull()
    expect(reopened.modulesCursor).toBe(0)
  })
})

describe('a shorter set never leaves the cursor past the end', () => {
  it('re-clamps when the order changes under it', () => {
    // The manager can hand over a smaller set (a plugin unloaded, a failed
    // reload). A cursor left at 2 on a two-row list addresses nothing, and the
    // failure mode is a key that silently does nothing.
    const s = open(ORDER, 2)
    const after = appReducer(s, { type: 'setModuleOrder', order: ['llm', 'compaction'] })
    expect(after.moduleCount).toBe(2)
    expect(after.modulesCursor).toBe(1)
  })
})

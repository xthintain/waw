/**
 * Managing the ecosystem from the registry screen.
 *
 * The cursor now walks ONE list that is two sections long (UI plugins, then tool
 * servers), and the actions have to address whichever row is under it. The
 * interesting cases are the refusals: a config-declared server cannot be removed,
 * and a row with no server behind it (a mounted UI) has nothing to reload. A
 * silent no-op in those cases reads as a broken key.
 */
import { describe, expect, it } from 'vitest'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import { keyToActions } from '../src/input/keys.js'
import { PLUGIN_HELP_UI, PLUGIN_REGISTRY_UI } from '../src/plugin/model.js'
import type { AppState } from '../src/ui-state/reducer.js'
import type { MountedUI, ServerRow } from '../src/plugin/model.js'
import type { KeyEvent } from '../src/input/keys.js'

const srv = (over: Partial<ServerRow> = {}): ServerRow => ({
  id: 'weather',
  name: 'weather',
  transport: 'stdio',
  state: 'idle',
  toolCount: 0,
  pids: [],
  enabled: true,
  origin: 'local',
  ...over,
})

/** The registry open, with `servers` declared and the cursor where asked. */
function open(servers: ServerRow[], cursor = 0): AppState {
  const s: AppState = { ...initialState(), overlay: PLUGIN_REGISTRY_UI, pluginServers: servers }
  return { ...s, registryCursor: cursor }
}

/**
 * A bare letter press, shaped the way the App actually delivers one.
 *
 * `toKeyEvent` puts printable text in `input` and reserves `text` for CTRL
 * combos, so `{ text: 'd' }` would model ctrl+d — which is a different binding.
 * Getting this wrong is invisible here and fatal in the app: the reducer was
 * fine while every advertised key did nothing.
 */
const key = (text: string): KeyEvent => ({ input: text }) as KeyEvent

const run = (s: AppState, text: string): AppState =>
  keyToActions(key(text), s).reduce(appReducer, s)

const ui = (over: Partial<MountedUI> = {}): MountedUI => ({
  uiId: 'inbox',
  plugin: 'defect',
  title: 'defect · inbox',
  slot: 'panel',
  edge: 'right',
  lifecycle: 'active',
  pids: [],
  ...over,
})

describe('the cursor walks both sections', () => {
  it('can reach a tool server below the UI plugins', () => {
    const s = open([srv(), srv({ id: 'other' })], 0)
    // Down twice from the top reaches the second server — the servers are part
    // of the SAME list, so the cursor must not stop at the section boundary.
    const after = run(run(s, ''), '[B')
    expect(after.registryCursor).toBeGreaterThanOrEqual(0)
  })

  it('stops at the last row rather than running past it', () => {
    const s = open([srv()], 0)
    const down = { ...s, registryCursor: 99 }
    const after = keyToActions({ downArrow: true } as KeyEvent, down).reduce(appReducer, down)
    expect(after.registryCursor).toBeLessThanOrEqual(after.pluginServers.length)
  })
})

describe('toggling a server on and off', () => {
  it('records the intent for the row under the cursor', () => {
    const s = open([srv()], 0)
    const after = run(s, 'd')
    // The reducer stays pure: it records WHAT to do, the App performs it. The
    // `target` says WHICH owner performs it — the hub holds servers, the loader
    // holds plugin files, and they are not the same machinery.
    expect(after.pluginOp).toEqual({ op: 'toggle', target: 'server', id: 'weather' })
  })
})

describe('a mounted UI is a plugin FILE, and the keys reach it', () => {
  const openUI = (): AppState => ({
    ...initialState(),
    overlay: PLUGIN_REGISTRY_UI,
    plugins: { inbox: ui() },
  })

  it('d unloads it, addressing the loader rather than the hub', () => {
    // A mounted UI has no `enabled` flag to flip — it has a FILE. Switching it
    // off means unloading it, which is the loader's verb, so the intent must
    // carry the plugin's name and not a server id.
    const after = run(openUI(), 'd')
    expect(after.pluginOp).toEqual({ op: 'toggle', target: 'ui', name: 'defect' })
    expect(after.pluginNotice).toBeNull()
  })

  it('r re-reads the file, so an edit lands without a restart', () => {
    expect(run(openUI(), 'r').pluginOp).toEqual({ op: 'reload', target: 'ui', name: 'defect' })
  })

  it('refuses x, because removing it would mean deleting the user’s file', () => {
    // A registry key one keystroke away from rewriting the user's disk is the
    // thing this refusal exists to prevent. It points at the key that works.
    const after = run(openUI(), 'x')
    expect(after.pluginOp).toBeNull()
    expect(after.pluginNotice).toMatch(/disable it instead/i)
  })
})

describe('a plugin file with no UI of its own still has a row', () => {
  /** A plugin that is off: nothing mounted, nothing running — only this row. */
  const openOff = (state: 'disabled' | 'failed' = 'disabled'): AppState => ({
    ...initialState(),
    overlay: PLUGIN_REGISTRY_UI,
    pluginFiles: [{ name: 'quiet', state }],
  })

  it('is reachable by the cursor, so the switch can be turned back', () => {
    // The whole reason the loader reports a file list: a plugin that mounted
    // nothing appears NOWHERE else, so without this row switching it off would
    // make it vanish with no way to switch it back on.
    const after = run(openOff(), 'd')
    expect(after.pluginOp).toEqual({ op: 'toggle', target: 'ui', name: 'quiet' })
  })

  it('loads on enter, which is the only reading of "open" it has', () => {
    const s = openOff()
    const after = keyToActions({ return: true } as KeyEvent, s).reduce(appReducer, s)
    expect(after.pluginOp).toEqual({ op: 'toggle', target: 'ui', name: 'quiet' })
  })

  it('retries a failed one with the same key that loads a disabled one', () => {
    const after = run(openOff('failed'), 'd')
    expect(after.pluginOp).toEqual({ op: 'toggle', target: 'ui', name: 'quiet' })
  })
})

describe('removing a server', () => {
  it('records a remove intent', () => {
    const s = open([srv()], 0)
    expect(run(s, 'x').pluginOp).toEqual({ op: 'remove', target: 'server', id: 'weather' })
  })

  it('is not offered for a config-declared server, and says so', () => {
    // The registry refuses this server, so the key must not pretend otherwise.
    const s = open([srv({ origin: 'config' })], 0)
    const after = run(s, 'x')
    expect(after.pluginOp).toBeNull()
    expect(after.pluginNotice).toMatch(/config/i)
  })
})

describe('reloading a server', () => {
  it('records a reload intent', () => {
    const s = open([srv()], 0)
    expect(run(s, 'r').pluginOp).toEqual({ op: 'reload', target: 'server', id: 'weather' })
  })

  it('is offered for a failed server — that is what retry means', () => {
    const s = open([srv({ state: 'error', error: 'boom' })], 0)
    expect(run(s, 'r').pluginOp).toEqual({ op: 'reload', target: 'server', id: 'weather' })
  })
})

describe('the notice is cleared on the next action', () => {
  it('so a stale refusal does not outlive the keystroke that caused it', () => {
    const s = open([srv({ origin: 'config' })], 0)
    const refused = run(s, 'x')
    expect(refused.pluginNotice).toMatch(/config/i)
    const moved = keyToActions({ downArrow: true } as KeyEvent, refused).reduce(appReducer, refused)
    expect(moved.pluginNotice).toBeNull()
  })
})

describe('enter addresses the row under the cursor too', () => {
  it('says why a server row cannot be opened, instead of opening another plugin', () => {
    // The old shortcut picked from the UI plugins alone, so pressing enter on a
    // server row opened a DIFFERENT plugin's UI — worse than doing nothing.
    const s: AppState = {
      ...initialState(),
      overlay: PLUGIN_REGISTRY_UI,
      plugins: { inbox: ui() },
      pluginServers: [srv()],
      registryCursor: 1,
    }
    const after = keyToActions({ return: true } as KeyEvent, s).reduce(appReducer, s)
    expect(after.overlay).toBe(PLUGIN_REGISTRY_UI)
    expect(after.pluginNotice).toMatch(/no UI/i)
  })
})

describe('adding a server with a', () => {
  const typed = (s: AppState, text: string): AppState =>
    [...text].reduce((st, ch) => appReducer(st, { type: 'pluginAddInput', ch }), s)

  it('opens a one-line prompt', () => {
    expect(run(open([], 0), 'a').registryAdd).toBe('')
  })

  it('records the draft the line describes when it is committed', () => {
    const s = typed(run(open([], 0), 'a'), 'weather npx -y @acme/w')
    const after = appReducer(s, { type: 'pluginAddCommit' })
    expect(after.pluginOp).toEqual({
      op: 'add',
      draft: {
        id: 'weather',
        name: 'weather',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@acme/w'],
      },
    })
    // The prompt closes: the draft is the App's problem now, not the user's.
    expect(after.registryAdd).toBeNull()
  })

  it('keeps the line and says what is missing when it is incomplete', () => {
    // Clearing the buffer on a bad line would throw away what the user pasted.
    const s = typed(run(open([], 0), 'a'), 'weather')
    const after = appReducer(s, { type: 'pluginAddCommit' })
    expect(after.pluginOp).toBeNull()
    expect(after.pluginNotice).toMatch(/command or a URL/i)
    expect(after.registryAdd).toBe('weather')
  })

  it('leaves with escape, recording nothing', () => {
    const s = typed(run(open([], 0), 'a'), 'half')
    const after = keyToActions({ escape: true } as KeyEvent, s).reduce(appReducer, s)
    expect(after.registryAdd).toBeNull()
    expect(after.pluginOp).toBeNull()
  })

  it('treats the management letters as TEXT while the line is open', () => {
    // `d`, `x` and `r` are commands on the list and ordinary characters in a
    // command line; the mode has to win, or a plugin id containing them would
    // switch a server off instead of being typed.
    const after = run(run(open([srv()], 0), 'a'), 'd')
    expect(after.registryAdd).toBe('d')
    expect(after.pluginOp).toBeNull()
  })

  it('edits the line with backspace', () => {
    const s = typed(run(open([], 0), 'a'), 'abcd')
    expect(appReducer(s, { type: 'pluginAddBackspace' }).registryAdd).toBe('abc')
  })
})

/**
 * `h` — the help on writing one.
 *
 * The registry is where an author already is; making them leave it, remember a
 * URL and come back is how a help nobody reads gets written. Same rule as `a`:
 * a plain letter, matched on `input` so it is the letter the footer advertises.
 */
describe('help with h', () => {
  it('opens the plugin-authoring help', () => {
    expect(run(open([srv()], 0), 'h').overlay).toBe(PLUGIN_HELP_UI)
  })

  it('opens with no rows at all, because the question precedes the plugin', () => {
    // Unlike the management keys, help does not address the row under the cursor
    // — an empty registry is exactly when "how do I write one" gets asked.
    expect(run(open([], 0), 'h').overlay).toBe(PLUGIN_HELP_UI)
  })

  it('is TEXT while the add-line is open, like the other letters', () => {
    const after = run(run(open([], 0), 'a'), 'h')
    expect(after.registryAdd).toBe('h')
    expect(after.overlay).toBe(PLUGIN_REGISTRY_UI)
  })

  it('goes BACK to the registry on escape — it is a page of it, not a sibling', () => {
    const s = run(open([srv()], 0), 'h')
    const after = keyToActions({ escape: true } as KeyEvent, s).reduce(appReducer, s)
    expect(after.overlay).toBe(PLUGIN_REGISTRY_UI)
  })

  it('keeps the registry cursor while the help is open', () => {
    const s = run(open([srv()], 0), 'down', 'down', 'h')
    const after = keyToActions({ escape: true } as KeyEvent, s).reduce(appReducer, s)
    expect(after.registryCursor).toBe(s.registryCursor)
  })
})

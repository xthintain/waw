/**
 * Runtime changes must survive a restart — otherwise "registry" is a misnomer.
 *
 * A plugin added in a session and gone the next morning is a plugin the user has
 * to add again every time, and a plugin removed but resurrected is worse: it
 * looks like the removal silently failed. So every mutation the hub offers has
 * to reach `plugins.json` and come back on the next boot.
 *
 * The split that makes this safe: a server declared in config.json stays THERE —
 * it is merged in and outranks the store on an id clash, and the store never
 * claims a copy of it. (config.json is still written, but only with the user's
 * own settings — the model and `disabledPlugins`; see `saveConfigPatch` in
 * app.tsx. What it must never receive is a SECOND home for a server the user
 * put in it.) plugins.json is where the program records what it learned.
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PluginStore } from '../src/plugin-hub/store.js'
import { createPluginHub } from '../src/agent/composition.js'
import { createToolHandle } from '../src/plugin/tool-handle.js'
import type { AppConfig } from '../src/config/index.js'
import type { PluginServer } from '../src/plugin-hub/types.js'

let dir: string
const storePath = () => join(dir, 'plugins.json')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'waw-plugins-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const readStore = (): { servers: PluginServer[] } =>
  JSON.parse(readFileSync(storePath(), 'utf8')) as { servers: PluginServer[] }

const cfg = (over: Partial<AppConfig['plugins']> = {}): AppConfig =>
  ({
    stub: true,
    workspaceRoot: process.cwd(),
    configDir: dir,
    llm: {
      model: 'stub',
      wireFormat: 'openai_chat',
      temperature: 0,
      reasoningEffort: 'off',
      contextTokens: 128_000,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
    toolBlacklist: [],
    plugins: { storePath: storePath(), autoLoad: [], servers: [], ...over },
  }) as AppConfig

const srv = (id: string, over: Partial<PluginServer> = {}): PluginServer => ({
  id,
  name: id,
  transport: 'stdio',
  command: 'node',
  origin: 'local',
  ...over,
})

describe('the store round-trips a declaration', () => {
  it('persists an upsert and reads it back', () => {
    const store = new PluginStore(storePath())
    store.upsert(srv('weather', { args: ['-y', 'mcp-weather'] }))
    // A fresh store, as the next boot would build.
    const again = new PluginStore(storePath())
    expect(again.list()).toHaveLength(1)
    expect(again.get('weather')).toMatchObject({
      id: 'weather',
      transport: 'stdio',
      command: 'node',
      args: ['-y', 'mcp-weather'],
    })
  })

  it('persists a removal', () => {
    const store = new PluginStore(storePath())
    store.upsert(srv('a'))
    store.upsert(srv('b'))
    expect(store.remove('a')).toBe(true)
    expect(new PluginStore(storePath()).list().map((s) => s.id)).toEqual(['b'])
  })

  it('round-trips the off-decision — a parked plugin stays parked', () => {
    // Disabled is not deleted: the declaration survives so re-enabling does not
    // mean re-entering the command and its arguments. The DECISION is stored
    // apart from the declaration (see `PluginStore`), because a plugin-declared
    // server loses its declaration on every unload and the switch has to outlive
    // that — which is the whole reason the two are not one field.
    const store = new PluginStore(storePath())
    store.upsert({ ...srv('parked'), enabled: false })
    const again = new PluginStore(storePath())
    expect(again.disabledIds()).toEqual(['parked'])
    expect(again.get('parked')).toBeDefined()
  })

  it('a removal takes the declaration but leaves the decision', () => {
    const store = new PluginStore(storePath())
    store.upsert({ ...srv('gone'), enabled: false })
    expect(store.remove('gone')).toBe(true)
    const again = new PluginStore(storePath())
    expect(again.get('gone')).toBeUndefined()
    expect(again.disabledIds()).toEqual(['gone'])
  })
})

describe('the hub persists what it is told to', () => {
  it('an added server survives a restart', () => {
    const hub = createPluginHub(cfg())
    hub.addServer(srv('weather'))
    // A second hub, built the way boot builds it: store + config merged.
    const next = createPluginHub(cfg())
    expect(next.status().map((s) => s.id)).toEqual(['weather'])
  })

  it('a removed server stays gone after a restart', () => {
    const hub = createPluginHub(cfg())
    hub.addServer(srv('temp'))
    expect(hub.removeServer('temp').ok).toBe(true)
    const next = createPluginHub(cfg())
    expect(next.status().map((s) => s.id)).toEqual([])
  })

  it('a disabled server comes back disabled', () => {
    const hub = createPluginHub(cfg())
    hub.addServer(srv('noisy'))
    hub.setEnabled('noisy', false)
    const next = createPluginHub(cfg())
    expect(next.status().map((s) => [s.id, s.enabled])).toEqual([['noisy', false]])
  })

  it('a re-enabled server comes back enabled', () => {
    const hub = createPluginHub(cfg())
    hub.addServer(srv('noisy'))
    hub.setEnabled('noisy', false)
    hub.setEnabled('noisy', true)
    expect(createPluginHub(cfg()).status()[0]!.enabled).toBe(true)
  })

  it('keeps a plugin-declared server switched off across an unload', () => {
    // What a plugin's own server actually goes through: the plugin declares it,
    // the user switches it off, and then the HOST takes the declaration back when
    // the plugin unloads — on a clean quit, every single time (a hard kill is the
    // only reason it would not). A switch stored only on that declaration would be
    // erased right here, and the plugin's re-declaration next boot would silently
    // turn the server back on: the user's `d` forgotten, with nothing to explain it.
    const hub = createPluginHub(cfg())
    const declared = { ...srv('from-plugin'), declaredBy: 'p' }
    hub.addServer(declared)
    hub.setEnabled('from-plugin', false)
    expect(hub.removeServersOf('p')).toEqual(['from-plugin'])

    // Next boot, and the plugin declares it again — as it does on every load.
    const next = createPluginHub(cfg())
    next.addServer(declared)
    expect(next.status().map((s) => [s.id, s.enabled])).toEqual([['from-plugin', false]])
  })

  it('keeps an in-process server switched off when its plugin re-registers it', async () => {
    // The harsher form of the same case. A plugin's in-process tools are FUNCTIONS
    // in its own file, so re-registering them on load is not avoidable — and their
    // declaration cannot even be stored (`transport: 'local'` is session-scoped by
    // design). The off-decision is the only thing that can carry across, which is
    // exactly why it is stored apart from the declaration.
    const hub = createPluginHub(cfg())
    const h = createToolHandle({ plugin: 'p', serverId: 'plugin:p', sink: hub })
    expect(h.register({ name: 'demo::now' }, () => 'now').ok).toBe(true)
    hub.setEnabled('plugin:p', false)
    expect(hub.removeServersOf('p')).toEqual(['plugin:p'])

    const next = createPluginHub(cfg())
    const h2 = createToolHandle({ plugin: 'p', serverId: 'plugin:p', sink: next })
    expect(h2.register({ name: 'demo::now' }, () => 'now').ok).toBe(true)
    // Parked: the row exists and says so, and the tool is out of the CATALOGUE —
    // not merely unadvertised, which `search` would still find.
    expect(next.status().map((s) => [s.id, s.enabled])).toEqual([['plugin:p', false]])
    expect(next.search('demo::now')).toEqual([])

    // The switch still works the other way, which is what the row is for: on, then
    // loaded, and the tool answers from the handler its plugin just re-registered.
    next.setEnabled('plugin:p', true)
    await next.load(['demo::now'])
    expect(next.search('demo::now').map((t) => t.name)).toEqual(['demo::now'])
  })
})

describe('a config-declared server is never rewritten into the store', () => {
  it('disabling one does not write it to plugins.json', () => {
    // config.json is the user's own file. Recording a session-level toggle into
    // the program's store would let the two disagree about the same server.
    const hub = createPluginHub(cfg({ servers: [srv('from-config', { origin: 'config' })] }))
    hub.setEnabled('from-config', false)
    // Nothing was added to the store — the entry is still only in config.
    let raw: { servers: PluginServer[] } | null = null
    try {
      raw = readStore()
    } catch {
      /* no file written at all is also correct */
    }
    expect(raw?.servers ?? []).toEqual([])
    // …and it is still declared, and still disabled, through config.
    expect(hub.status().map((s) => [s.id, s.enabled])).toEqual([['from-config', false]])
  })
})

describe('the store tolerates a corrupt file without losing the session', () => {
  it('starts empty on unparseable JSON', () => {
    writeFileSync(storePath(), '{ not json at all', 'utf8')
    expect(new PluginStore(storePath()).list()).toEqual([])
  })

  it('loses only the bad entry, not the whole catalogue', () => {
    writeFileSync(
      storePath(),
      JSON.stringify({
        servers: [srv('good'), { id: 'bad' /* no transport */ }, srv('also-good')],
      }),
      'utf8',
    )
    expect(new PluginStore(storePath()).list().map((s) => s.id)).toEqual(['good', 'also-good'])
  })
})

describe('persisting one change keeps every other off-decision', () => {
  /**
   * `persist()` hands the store the WHOLE list on every mutation, and a
   * declaration never carries `enabled` (the decision lives in the store's own
   * set). So a list written without the flag reads as "switched on" and one
   * `addServer` — installing a plugin, saving a skill book — would silently
   * re-enable every plugin the user had parked.
   */
  it('adding a server does not re-enable a parked one', () => {
    const hub = createPluginHub(cfg())
    hub.addServer(srv('parked'))
    hub.setEnabled('parked', false)
    hub.addServer(srv('newcomer'))

    expect(
      createPluginHub(cfg())
        .status()
        .map((s) => [s.id, s.enabled]),
    ).toEqual([
      ['parked', false],
      ['newcomer', true],
    ])
  })

  it('re-declaring a plugin server does not re-enable the others', () => {
    const hub = createPluginHub(cfg())
    hub.addServer({ ...srv('a', { declaredBy: 'p' }) })
    hub.addServer(srv('b'))
    hub.setEnabled('b', false)
    // The same id with a new declaration is what a plugin reload and a skill
    // save both do.
    hub.addServer({ ...srv('a', { declaredBy: 'p' }), name: 'a renamed' })

    const next = createPluginHub(cfg())
    expect(next.status().map((s) => [s.id, s.enabled])).toEqual([
      ['a', true],
      ['b', false],
    ])
    expect(next.listServers().find((s) => s.id === 'a')?.name).toBe('a renamed')
  })
})

describe('servers of an uninstalled plugin', () => {
  /**
   * Uninstalling a plugin file leaves nothing to unload, so `removeServersOf`
   * never runs for it and its `declaredBy` rows would stay in the list forever,
   * with no tool behind them and nothing to explain them. The loader knows which
   * plugin files exist; this is what turns that into cleanup.
   */
  it('are taken back at boot, and the removal is persisted', () => {
    const hub = createPluginHub(cfg())
    hub.addServer({ ...srv('from-gone'), declaredBy: 'gone' })
    hub.addServer({ ...srv('from-here'), declaredBy: 'here' })
    hub.addServer(srv('hand-written'))

    expect(hub.pruneOrphanServers(['here'])).toEqual(['from-gone'])
    expect(
      hub
        .status()
        .map((s) => s.id)
        .sort(),
    ).toEqual(['from-here', 'hand-written'])
    expect(
      new PluginStore(storePath())
        .list()
        .map((s) => s.id)
        .sort(),
    ).toEqual(['from-here', 'hand-written'])
  })

  it('keeps a disabled or broken plugin’s servers — only a missing file is uninstalled', () => {
    const hub = createPluginHub(cfg())
    hub.addServer({ ...srv('from-off'), declaredBy: 'off' })
    // The loader lists a disabled or failed file all the same, so its name is
    // still in the known set; nothing is pruned and the row keeps its reason.
    expect(hub.pruneOrphanServers(['off', 'broken'])).toEqual([])
    expect(hub.status().map((s) => s.id)).toEqual(['from-off'])
  })
})

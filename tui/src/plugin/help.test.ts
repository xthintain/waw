/**
 * The help text is documentation, and documentation rots silently.
 *
 * So the two claims it makes are pinned to reality rather than proofread:
 *
 *   · every `api` name it prints must EXIST on a real `PluginApi` — a help that
 *     omits a capability is worse than none, because the author concludes the
 *     capability is not there and stops looking;
 *   · the skeleton it hands out must actually run — one that does not parse is a
 *     trap for the reader who copies it first, which is everyone.
 *
 * The skeleton's *end-to-end* run (through the real loader, with the real hub)
 * lives in `test/plugin-help.test.ts`; this file checks it terminates correctly
 * against a recording api, which is the part that has nothing to do with ink.
 */
import { describe, expect, it } from 'vitest'
import { PIPELINE_LIST } from '../core/pipeline-names.js'
import { createPluginApi } from './api.js'
import { EMPTY_MODULE_HANDLE } from './loader.js'
import { EMPTY_TOOL_HANDLE } from './tool-handle.js'
import type { PluginApi } from './api.js'
import type { MountRequest } from './model.js'
import {
  PLUGIN_API_SURFACE,
  PLUGIN_MOUNT_VALUES,
  PLUGIN_PIPELINES,
  PLUGIN_SKELETON,
  formatPluginHelp,
  pluginContractText,
} from './help.js'

function realApi(): PluginApi {
  return createPluginApi({
    name: 'probe',
    host: {
      mount: () => {},
      status: () => {},
      unmount: () => {},
      open: () => {},
      close: () => {},
      closeOf: () => () => {},
    },
    servers: () => [],
    addServer: async () => ({ ok: true }),
    tools: EMPTY_TOOL_HANDLE,
    modules: EMPTY_MODULE_HANDLE,
  })
}

/** Walk a dotted path, so a typo in the help surfaces as a failed assertion. */
function at(root: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((o, k) => (o == null ? o : (o as Record<string, unknown>)[k]), root)
}

describe('the documented api surface', () => {
  const api = realApi()

  it('has a group for every capability, and no empty group', () => {
    expect(PLUGIN_API_SURFACE.length).toBeGreaterThan(0)
    for (const g of PLUGIN_API_SURFACE) expect(g.entries.length, g.group).toBeGreaterThan(0)
  })

  // One case per documented name, so a failure says WHICH name is a lie.
  for (const group of PLUGIN_API_SURFACE) {
    for (const entry of group.entries) {
      for (const key of entry.keys) {
        it(`documents ${key}, which exists`, () => {
          expect(at(api, key), `${key} is documented but not on the api`).toBeDefined()
        })
      }
    }
  }

  it('does not advertise a mutating power the api does not have', () => {
    // The read-only rule is a claim the help makes in prose, and it is the one an
    // author is most likely to assume away. Pin it: no documented name suggests
    // controlling ANOTHER plugin.
    const sigs = PLUGIN_API_SURFACE.flatMap((g) => g.entries.map((e) => e.sig)).join(' ')
    for (const forbidden of ['disable(', 'enable(', 'removePlugin', 'unloadPlugin']) {
      expect(sigs).not.toContain(forbidden)
    }
  })
})

describe('the pipelines and mount values it lists', () => {
  it('names exactly the chains `core/pipeline-names.ts` declares, in order', () => {
    // The help is what an author reads; `PIPELINE_LIST` is what the bridge
    // resolves against. A name in one and not the other is a refused insert the
    // author cannot explain. `agent/pipelines.test.ts` closes the same loop
    // against the bag the composition actually builds.
    expect(PLUGIN_PIPELINES.map((p) => p.name)).toEqual([...PIPELINE_LIST])
  })

  it('lists the three mount-value sets with their real members', () => {
    const byName = Object.fromEntries(PLUGIN_MOUNT_VALUES.map((v) => [v.name, v.values]))
    expect(byName.slot).toContain('panel')
    expect(byName.slot).toContain('topbar')
    expect(byName.slot).toContain('overlay')
    expect(byName.edge).toContain('left')
    expect(byName.edge).toContain('right')
    expect(byName.edge).toContain('bottom')
    for (const l of ['boot', 'active', 'done', 'error']) expect(byName.lifecycle).toContain(l)
  })
})

describe('the contract text', () => {
  const text = pluginContractText()

  it('leads with where the file goes and what the suffix means', () => {
    expect(text).toContain('.plugin.mjs')
    expect(text).toContain('<configDir>/plugins/')
  })

  it('says the tools are gated, not merely registered', () => {
    // The single most surprising rule, and the one an author gets wrong first.
    expect(text).toContain('tool::search')
    expect(text).toContain('tool::load')
    expect(text).toMatch(/registering does NOT make a tool callable/i)
  })

  it('says failures are refusals rather than exceptions', () => {
    expect(text).toContain('refusal')
    expect(text).toContain('{ ok: false, reason }')
  })

  it('says the api is read-only about other plugins', () => {
    expect(text).toMatch(/read-only about other plugins/i)
  })

  it('embeds the skeleton, so the text stands alone', () => {
    expect(text).toContain('my.plugin.mjs')
    expect(text).toContain('api.tools.register(')
  })
})

describe('the skeleton', () => {
  it('is a module whose default export is a factory', async () => {
    // Imported from a data URL, so this checks that it PARSES — the failure a
    // reader copying it would hit first, and the one a string in a variable
    // otherwise hides until someone tries it.
    const mod = (await import(
      `data:text/javascript;base64,${Buffer.from(PLUGIN_SKELETON).toString('base64')}`
    )) as { default: unknown }
    expect(typeof mod.default).toBe('function')
  })

  it('registers a tool, mounts a surface, and gives both back on dispose', async () => {
    // A recording api, built the same way the loader builds one, so the skeleton
    // is exercised against the real shape rather than a shape invented here.
    const tools = new Map<string, (a: Record<string, unknown>) => unknown>()
    const mounts: MountRequest[] = []
    const unmounted: string[] = []
    const api = createPluginApi({
      name: 'my',
      host: {
        mount: (req) => void mounts.push(req),
        status: () => {},
        unmount: (uiId) => void unmounted.push(uiId),
        open: () => {},
        close: () => {},
        closeOf: () => () => {},
      },
      servers: () => [],
      addServer: async () => ({ ok: true }),
      tools: {
        register: (spec, handler) => {
          tools.set(spec.name, handler)
          return { ok: true }
        },
        unregister: (name) => {
          tools.delete(name)
          return { ok: true }
        },
        names: () => [...tools.keys()],
      },
      modules: EMPTY_MODULE_HANDLE,
    })

    const factory = (await import(
      `data:text/javascript;base64,${Buffer.from(PLUGIN_SKELETON).toString('base64')}`
    )) as { default: (a: PluginApi) => unknown }
    const dispose = factory.default(api)

    expect([...tools.keys()]).toEqual(['my::hello'])
    expect(mounts.map((m) => `${m.uiId}:${m.slot}`)).toEqual(['my.panel:panel'])
    // A string handler result is the one-text-block case the tool handle wraps.
    expect(await tools.get('my::hello')!({ who: 'world' })).toBe('hello, world')

    expect(typeof dispose).toBe('function')
    ;(dispose as () => void)()
    expect([...tools.keys()]).toEqual([])
    expect(unmounted).toEqual(['my.panel'])
  })
})

describe('formatPluginHelp', () => {
  it('reports the directory in force, then the static contract', () => {
    const out = formatPluginHelp({ configDir: '/tmp/somewhere/tui', servers: [] })
    expect(out).toContain('/tmp/somewhere/tui')
    expect(out).toContain('(no tool servers declared yet)')
    expect(out).toContain(pluginContractText())
  })

  it('lists the servers it was handed, as the registry draws them', () => {
    const out = formatPluginHelp({
      configDir: '/x',
      servers: [{ id: 'plugin:websearch', state: 'active', toolCount: 2 }],
    })
    expect(out).toContain('plugin:websearch — active · 2 tools')
    expect(out).not.toContain('no tool servers declared yet')
  })
})

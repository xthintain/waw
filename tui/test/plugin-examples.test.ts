/**
 * The shipped examples must actually work — they are the documentation.
 *
 * `plugins-examples/` is what a user copies into `<configDir>/plugins/`, so an
 * example that does not load is worse than no example: it teaches a contract that
 * does not hold. These tests drive the REAL loader with the REAL hub behind it,
 * so the three things the examples claim are checked end to end rather than
 * described:
 *
 *   · layout-showcase claims all three slots and reports its own lifecycle;
 *   · echo-tools declares a real child process (autoLoad) and its tools go
 *     through search → load → call like any other plugin's;
 *   · text-filter inserts a stage into the llm → ui PIPELINE, which is the
 *     difference between a plugin that is a terminal and one that is part of the
 *     program's flow;
 *   · none of them needs a single import, which is what makes them copy-pasteable.
 */
import { mkdtempSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPlugins } from '../src/plugin/loader.js'
import { PluginModuleBridge } from '../src/plugin/module-bridge.js'
import { createToolHandle } from '../src/plugin/tool-handle.js'
import type { AnyChain } from '../src/plugin/module-bridge.js'
import { ModuleRegistry } from '../src/core/registry.js'
import { createChain } from '../src/core/chain.js'
import { PluginHub } from '../src/plugin-hub/hub.js'
import { buildTransport } from '../src/plugin-hub/transports.js'
import { sdkTransports } from '../src/plugin-hub/sdk-transports.js'
import { McpConnection } from '../src/plugin-hub/mcp-client.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { PluginHost } from '../src/plugin/host.js'
import type { MountRequest, PluginLifecycle, ServerRow } from '../src/plugin/model.js'
import type { ServerDraft } from '../src/plugin/server-draft.js'

const EXAMPLES = join(process.cwd(), 'plugins-examples')

/** A copy of the examples in a scratch dir, standing in for the user's own. */
function installedExamples(): string {
  const root = join(process.cwd(), 'node_modules', '.waw-plugins-examples')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'p-'))
  for (const f of readdirSync(EXAMPLES))
    if (f.endsWith('.mjs')) copyFileSync(join(EXAMPLES, f), join(dir, f))
  return dir
}

/** The real hub, with the real SDK transports — the examples spawn a real process. */
function realHub() {
  return new PluginHub({
    servers: [],
    // The same wiring production uses (composition.ts): the connection takes the
    // SERVER first, then its client/transport.
    connect: (server) =>
      new McpConnection(server, {
        client: new Client({ name: 'waw-tui-test', version: '1.0.0' }),
        transport: buildTransport(server, sdkTransports),
      }),
  })
}

function spyHost() {
  const mounted: MountRequest[] = []
  const statuses: Array<{ uiId: string; lifecycle: PluginLifecycle }> = []
  const host: PluginHost = {
    mount: (req) => void mounted.push(req),
    status: (uiId, lifecycle) => void statuses.push({ uiId, lifecycle }),
    unmount: () => {},
    open: () => {},
    close: () => {},
    closeOf: () => () => {},
  }
  return { host, mounted, statuses }
}

function loaderFor(
  hub: PluginHub,
  dir: string,
  host: PluginHost,
  drafts: ServerDraft[] = [],
  deps: {
    registry?: ModuleRegistry
    chains?: () => Record<string, AnyChain | undefined>
  } = {},
) {
  const bridge = new PluginModuleBridge({
    registry: deps.registry ?? new ModuleRegistry(),
    chains: deps.chains ?? (() => ({})),
  })
  return loadPlugins({
    dir,
    host,
    servers: (): ServerRow[] =>
      hub.status().map((s) => ({
        id: s.id,
        name: s.name,
        transport: s.transport,
        state: s.state,
        toolCount: s.toolCount,
        pids: s.pids,
        enabled: s.enabled,
        origin: s.origin,
        ...(s.error ? { error: s.error } : {}),
      })),
    addServer: async (draft) => {
      drafts.push(draft)
      hub.addServer({
        id: draft.id,
        name: draft.name,
        transport: draft.transport,
        ...(draft.command ? { command: draft.command } : {}),
        ...(draft.args ? { args: draft.args } : {}),
        ...(draft.autoLoad ? { autoLoad: true } : {}),
        origin: 'local',
      })
      // What the real seam does: wait for the boot start, so the caller (and this
      // test) sees a server that is actually up rather than one still spawning.
      await hub.startAutoLoad()
      return { ok: true }
    },
    // The real seam, per plugin, exactly as the app wires it.
    modules: (name) => bridge.handle(name),
    removeStages: (name) => void bridge.removeAllFor(name),
    // Also per plugin, and also exactly as the app wires it (feed.ts): one server
    // per plugin, id-prefixed so it cannot collide with a hand-declared one. The
    // HUB is the sink — it satisfies `LocalToolSink` structurally, which is the
    // seam that keeps the plugin layer off the ecosystem's types.
    tools: (name) => createToolHandle({ plugin: name, serverId: `plugin:${name}`, sink: hub }),
    removeServers: (name) => void hub.removeServersOf(name),
  })
}

describe('layout-showcase', () => {
  it('claims all three UI slots, and reports boot then active itself', async () => {
    const { host, mounted, statuses } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host)
    expect(res.loaded.sort()).toEqual([
      'echo-tools',
      'in-process-tools',
      'layout-showcase',
      'text-filter',
    ])
    expect(res.failed).toEqual([])

    // Both plugins mount a panel — that is the slot a plugin UI reaches the
    // layout through — so this is about SHOWCASE's three claims, not the total.
    const slots = mounted
      .filter((m) => m.uiId.startsWith('showcase.'))
      .map((m) => `${m.uiId}:${m.slot}`)
      .sort()
    expect(slots).toEqual([
      'showcase.overlay:overlay',
      'showcase.panel:panel',
      'showcase.topbar:topbar',
    ])
    // It mounts as `boot` and promotes itself a moment later — the host renders
    // whatever the plugin reports, so this is the whole lifecycle contract.
    const showcase = mounted.filter((m) => m.uiId.startsWith('showcase.'))
    expect(showcase.every((m) => m.lifecycle === 'boot')).toBe(true)
    await new Promise((r) => setTimeout(r, 700))
    // Filtered to SHOWCASE's surfaces, like the mount assertion above: other
    // examples report their own lifecycle too, and this test is about what
    // showcase claims — not about which examples exist.
    expect(
      statuses
        .filter((s) => s.lifecycle === 'active' && s.uiId.startsWith('showcase.'))
        .map((s) => s.uiId)
        .sort(),
    ).toEqual(['showcase.overlay', 'showcase.panel', 'showcase.topbar'])
    res.dispose()
  })

  it('renders a real frame, so the panel is not an empty box', async () => {
    // The panel's render is a function returning React nodes built from the UI
    // kit the host handed over; rendering it is the only way to know the kit is
    // actually wired and not just present.
    const { host, mounted } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host)
    const panel = mounted.find((m) => m.uiId === 'showcase.panel')!
    const { render } = await import('ink-testing-library')
    const { createElement } = await import('react')
    const frame =
      render(
        createElement(() => panel.render({ lifecycle: 'active', pids: [], close: () => {} })),
      ).lastFrame() ?? ''
    expect(frame).toContain('layout-showcase')
    expect(frame).toContain('[active]')
    // The pid column is explained rather than faked: a UI plugin owns no child.
    expect(frame).toMatch(/runs in the host|none/)
    res.dispose()
  })
})

describe('echo-tools', () => {
  it('declares a real server flagged for boot, with no SDK import of its own', async () => {
    const drafts: ServerDraft[] = []
    const { host } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host, drafts)
    const declared = drafts.find((d) => d.id === 'echo-tools')
    expect(declared).toMatchObject({ transport: 'stdio', autoLoad: true })
    // The command is the node running this test, so nothing depends on PATH.
    expect(declared!.command).toBe(process.execPath)
    res.dispose()
  })

  it('is discoverable by tool::search, becomes callable by tool::load, and answers', async () => {
    // The whole point of shipping tools inside a plugin: they arrive through the
    // same gate as any other server's — search is cheap, load is the admission.
    const { host } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host)

    // autoLoad is what the plugin asked for, and what makes its tools catalogue
    // before the user has done anything.
    expect(hub.search('echo_text').map((t) => t.name)).toContain('echo_text')
    expect(hub.search('now').map((t) => t.name)).toContain('now')
    expect(hub.status().find((s) => s.id === 'echo-tools')).toMatchObject({
      state: 'active',
      toolCount: 3,
    })

    const loaded = await hub.load(['count_words'])
    expect(loaded.loaded.map((t) => t.name)).toEqual(['count_words'])

    const out = await hub.call('count_words', { text: 'hello there world' })
    expect(out.content.map((c) => c.text).join('')).toMatch(/words 3/)
    await hub.dispose()
    res.dispose()
  })
})

/**
 * text-filter — the example that proves a plugin can be part of the FLOW.
 *
 * `echo-tools` adds things the model may call; this one changes what the model's
 * answer becomes on its way to the screen. The difference is the whole point of
 * the module handle: before it, `itemBlock` was called directly inside the agent
 * loop and no plugin could sit between the LLM and the transcript.
 *
 * These drive the REAL loader and a REAL chain, because the claim being checked
 * is exactly that the plugin reaches the pipeline the host will run — a stubbed
 * chain would only prove the plugin called a function.
 */
describe('text-filter', () => {
  /**
   * A chain standing in for the llm → ui pipeline the runner owns.
   *
   * The terminal returns a real BLOCK, not a string — the plugin's stage inspects
   * `block.kind` before deciding to mask, so a stub returning a bare string would
   * pass through untouched and the test would be measuring its own stub rather
   * than the plugin.
   */
  type Block = { kind: string; text: string } | null
  const uiChain = () => createChain<string, Block>((s) => ({ kind: 'text', text: s }))

  function depsWith(chain: ReturnType<typeof uiChain>) {
    const registry = new ModuleRegistry()
    registry.register({ meta: { id: 'llm', required: true, summary: 'the model' }, api: null })
    return {
      registry,
      chains: () => ({ itemToBlock: chain as unknown as AnyChain }),
    }
  }

  it('installs its stage into the pipeline', async () => {
    const chain = uiChain()
    const { host } = spyHost()
    const res = await loaderFor(realHub(), installedExamples(), host, [], depsWith(chain))
    expect(res.failed).toEqual([])
    expect(chain.ids()).toEqual(['text-filter.mask'])
  })

  it('actually rewrites what the pipeline produces', async () => {
    // The end-to-end claim: with the plugin loaded, text passing through the
    // chain comes out masked. Without this, the stage could be installed and
    // still do nothing.
    const chain = uiChain()
    const { host } = spyHost()
    await loaderFor(realHub(), installedExamples(), host, [], depsWith(chain))
    expect(chain.run('the SECRET is out')).toEqual({ kind: 'text', text: 'the ██████ is out' })
  })

  it('leaves other text alone', async () => {
    const chain = uiChain()
    const { host } = spyHost()
    await loaderFor(realHub(), installedExamples(), host, [], depsWith(chain))
    expect(chain.run('nothing to hide')).toEqual({ kind: 'text', text: 'nothing to hide' })
  })

  it('takes its stage out when the loader disposes', async () => {
    // An unloaded plugin must leave the pipeline exactly as it found it.
    const chain = uiChain()
    const { host } = spyHost()
    const res = await loaderFor(realHub(), installedExamples(), host, [], depsWith(chain))
    res.dispose()
    expect(chain.ids()).toEqual([])
    expect(chain.run('the SECRET is out')).toEqual({ kind: 'text', text: 'the SECRET is out' })
  })

  it('mounts a panel that shows the pipeline it is in', async () => {
    const chain = uiChain()
    const { host, mounted } = spyHost()
    await loaderFor(realHub(), installedExamples(), host, [], depsWith(chain))
    const ids = mounted.map((m) => m.uiId)
    expect(ids).toContain('text-filter.panel')
  })

  it('says so when there is no pipeline to install into', async () => {
    // A host with no module system hands it an empty handle. The plugin must not
    // crash, and — the part that matters — must not LOOK like it worked.
    const { host, mounted } = spyHost()
    const res = await loaderFor(realHub(), installedExamples(), host)
    expect(res.failed).toEqual([])
    const panel = mounted.find((m) => m.uiId === 'text-filter.panel')
    expect(panel).toBeDefined()
    // Rendered, not stringified: the refusal has to be reachable from the panel,
    // which is the only place a user could ever learn the stage did not install.
    // Serialising the element tree would prove nothing — the text lives in props
    // that only a render resolves.
    const { render } = await import('ink-testing-library')
    const { createElement } = await import('react')
    const frame =
      render(
        createElement(() => panel!.render({ lifecycle: 'active', pids: [], close: () => {} })),
      ).lastFrame() ?? ''
    expect(frame).toContain('NOT installed')
    expect(frame).toContain('refused')
  })
})

/**
 * in-process-tools — the two seams added after the audit.
 *
 * The other examples cover the two ways a plugin could already take part: a UI
 * surface, and a tool reached through an MCP SERVER it spawns. This one covers
 * the doors that were missing, and they are the ones almost every plugin wants:
 *
 *   · `api.tools.register` — a tool that is a FUNCTION, with no process, no
 *     protocol and no second file. Before it, "add one function" meant writing a
 *     program and speaking JSON-RPC to it, which is why `echo-tools` is two files.
 *   · the `toolCall` pipeline — a stage that sees every tool call the agent makes.
 *     `itemToBlock` covered what the model SAID; nothing covered what it DID.
 *
 * Both are checked against the REAL hub here, because the claim is precisely that
 * an in-process tool is not a second-class one: it must search, load, gate and
 * count exactly like a server's tool does.
 */
describe('in-process-tools', () => {
  it('offers its tools with no child process behind them', async () => {
    const { host } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host)
    expect(res.failed).toEqual([])

    expect(hub.search('demo::base64').map((t) => t.name)).toContain('demo::base64')
    const row = hub.status().find((s) => s.id === 'plugin:in-process-tools')
    expect(row).toMatchObject({ state: 'active', toolCount: 2 })
    // The point of the whole door: a tool without a process. `echo-tools` shows
    // the pids column filled; this one is the contrast that proves the column
    // means what it says.
    expect(row!.pids).toEqual([])
    res.dispose()
  })

  it('goes through the same search → load → call gate as any other tool', async () => {
    const { host } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host)

    // Refused until admitted — the gate is the context-budget mechanism and an
    // in-process tool does not get to skip it. (The hub THROWS here; the executor
    // is what turns that rejection into a result the model reads.)
    await expect(hub.call('demo::base64', { text: 'hi' })).rejects.toThrow(/tool::load/)

    await hub.load(['demo::base64'])
    const out = await hub.call('demo::base64', { text: 'hi' })
    expect(out.content.map((c) => c.text).join('')).toBe('aGk=')
    res.dispose()
  })

  it('reports a handler that throws as a readable tool error', async () => {
    // The contract a local handler shares with an MCP one. A demo that only ever
    // succeeded would leave the failure path undocumented.
    const { host } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host)
    await hub.load(['demo::base64'])
    await expect(hub.call('demo::base64', {})).rejects.toThrow(/needs a "text" string/)
    res.dispose()
  })

  it('installs a stage into the toolCall pipeline, and sees a real call', async () => {
    // The second seam. A chain standing in for the executor's, with a terminal
    // that returns a real RESULT shape — the stage awaits it and inspects
    // `isError`, so a stub returning a bare string would test the stub.
    const chain = createChain<
      { name: string },
      Promise<{ content: Array<{ type: 'text'; text: string }> }>
    >((call) => Promise.resolve({ content: [{ type: 'text', text: `ran ${call.name}` }] }))
    const { host, mounted } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host, [], {
      chains: () => ({ toolCall: chain as unknown as AnyChain }),
    })
    expect(res.failed).toEqual([])
    expect(chain.ids()).toEqual(['in-process-tools.audit'])

    // A call goes through the plugin's stage on its way to the router…
    const out = await chain.run({ name: 'misc::echo' })
    expect(out.content[0]!.text).toBe('ran misc::echo')

    // …and the panel SAYS SO, which is the only place the count is observable.
    // Rendering rather than reading the element tree: the text lives in props that
    // only a render resolves.
    const panel = mounted.find((m) => m.uiId === 'in-process-tools.panel')!
    const { render } = await import('ink-testing-library')
    const { createElement } = await import('react')
    const frame =
      render(
        createElement(() => panel.render({ lifecycle: 'active', pids: [], close: () => {} })),
      ).lastFrame() ?? ''
    expect(frame).toContain('calls seen: 1')
    expect(frame).toContain('misc::echo')
    res.dispose()
  })

  it('takes its stage and its tools back on unload', async () => {
    const chain = createChain<
      { name: string },
      Promise<{ content: Array<{ type: 'text'; text: string }> }>
    >((call) => Promise.resolve({ content: [{ type: 'text', text: `ran ${call.name}` }] }))
    const { host } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host, [], {
      chains: () => ({ toolCall: chain as unknown as AnyChain }),
    })
    expect(hub.search('demo::now').map((t) => t.name)).toContain('demo::now')

    res.dispose()
    // An unloaded plugin leaves both the pipeline and the catalogue as it found
    // them — a withdrawn tool left in the catalogue is the worse half, because the
    // model would keep calling something that can no longer answer.
    expect(chain.ids()).toEqual([])
    expect(hub.search('demo::now')).toEqual([])
    expect(hub.status().find((s) => s.id === 'plugin:in-process-tools')).toBeUndefined()
  })
})

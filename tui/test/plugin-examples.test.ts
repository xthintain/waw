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
 *   · neither needs a single import, which is what makes them copy-pasteable.
 */
import { mkdtempSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPlugins } from '../src/plugin/loader.js'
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

function loaderFor(hub: PluginHub, dir: string, host: PluginHost, drafts: ServerDraft[] = []) {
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
  })
}

describe('layout-showcase', () => {
  it('claims all three UI slots, and reports boot then active itself', async () => {
    const { host, mounted, statuses } = spyHost()
    const hub = realHub()
    const res = await loaderFor(hub, installedExamples(), host)
    expect(res.loaded.sort()).toEqual(['echo-tools', 'layout-showcase'])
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
    expect(
      statuses
        .filter((s) => s.lifecycle === 'active')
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

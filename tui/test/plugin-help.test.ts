/**
 * `plugin::help` — the ecosystem's help, as a built-in tool — and the skeleton it
 * hands out, driven through the REAL loader.
 *
 * Two claims are checked here that the co-located `src/plugin/help.test.ts` (which
 * has no filesystem and no hub) deliberately cannot:
 *
 *   · the tool is registered among the built-ins and answers with the live facts
 *     (where plugins load from, what is declared now), not a canned string;
 *   · the skeleton it prints is a plugin — write it to a directory, load it with
 *     the real loader, and its tool must go through search → load → call exactly
 *     like any shipped plugin's. A skeleton that only looks right is the one
 *     failure a reader cannot detect until it is too late.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLUGIN_SKELETON } from '../src/plugin/help.js'
import {
  PLUGIN_HELP_NAME,
  createPluginHelpHandler,
  registerPluginHelpTool,
} from '../src/agent/tools/plugin-help.js'
import { loadPlugins } from '../src/plugin/loader.js'
import { createToolHandle } from '../src/plugin/tool-handle.js'
import { PluginHub } from '../src/plugin-hub/hub.js'
import type { PluginHost } from '../src/plugin/host.js'
import type { MountRequest, ServerRow } from '../src/plugin/model.js'

/** A hub that declares one server without ever connecting to it. */
function hubWithOneServer(): PluginHub {
  const hub = new PluginHub({
    servers: [],
    // Never called: the server below is only DECLARED, which is all `status()`
    // needs to draw a row.
    connect: () => {
      throw new Error('this test declares a server, it never starts one')
    },
  })
  hub.addServer({
    id: 'plugin:websearch',
    name: 'websearch',
    transport: 'stdio',
    command: process.execPath,
    origin: 'local',
    declaredBy: 'websearch',
  })
  return hub
}

describe('plugin::help — the built-in tool', () => {
  it('is named plugin::help and built-in, so it survives a broken plugin', () => {
    const defs: string[] = []
    registerPluginHelpTool((def) => void defs.push(def.name), hubWithOneServer())
    expect(defs).toEqual([PLUGIN_HELP_NAME])
    expect(PLUGIN_HELP_NAME).toBe('plugin::help')
  })

  it('answers with the directory in force and the servers declared now', async () => {
    const hub = hubWithOneServer()
    const out = await createPluginHelpHandler(hub)({}, {} as never)
    const text = out.content.map((c) => c.text).join('')
    // The live half — a canned string would pass the contract assertions below
    // and still be wrong about this machine.
    expect(text).toContain('plugin:websearch')
    expect(text).toContain('where plugins load from RIGHT NOW')
    // The static half, so the two halves are one answer.
    expect(text).toContain('<configDir>/plugins/')
    expect(text).toContain('tool::load')
  })

  it('returns a result rather than throwing, being the call made when things are broken', async () => {
    const hub = hubWithOneServer()
    // A hub whose status() explodes stands in for any fault in the ecosystem.
    hub.status = () => {
      throw new Error('ecosystem on fire')
    }
    const out = await createPluginHelpHandler(hub)({}, {} as never)
    expect(out.isError).toBe(true)
    expect(out.content[0]!.text).toContain('plugin::help failed')
    expect(out.content[0]!.text).toContain('ecosystem on fire')
  })
})

/** The same wiring the app uses, trimmed to what the skeleton touches. */
function loaderFor(hub: PluginHub, dir: string, host: PluginHost) {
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
    addServer: async () => ({ ok: true }),
    tools: (name) => createToolHandle({ plugin: name, serverId: `plugin:${name}`, sink: hub }),
    removeServers: (name) => void hub.removeServersOf(name),
  })
}

describe('the skeleton, as a real plugin', () => {
  function installSkeleton(): string {
    const dir = mkdtempSync(join(process.cwd(), 'node_modules', '.waw-skeleton-'))
    writeFileSync(join(dir, 'my.plugin.mjs'), PLUGIN_SKELETON)
    return dir
  }

  it('loads, registers its tool, and mounts its panel', async () => {
    const hub = new PluginHub({ servers: [], connect: () => ({}) as never })
    const mounted: MountRequest[] = []
    const host: PluginHost = {
      mount: (req) => void mounted.push(req),
      status: () => {},
      unmount: () => {},
      open: () => {},
      close: () => {},
      closeOf: () => () => {},
    }
    const res = await loaderFor(hub, installSkeleton(), host)

    expect(res.failed).toEqual([])
    expect(res.loaded).toEqual(['my'])
    expect(mounted.map((m) => `${m.uiId}:${m.slot}`)).toEqual(['my.panel:panel'])
    res.dispose()
  })

  it('offers a tool that goes through search → load → call, then withdraws it', async () => {
    const hub = new PluginHub({ servers: [], connect: () => ({}) as never })
    const mounted: MountRequest[] = []
    const host: PluginHost = {
      mount: (req) => void mounted.push(req),
      status: () => {},
      unmount: () => {},
      open: () => {},
      close: () => {},
      closeOf: () => () => {},
    }
    const res = await loaderFor(hub, installSkeleton(), host)

    // Registered but NOT callable — the gate applies to the skeleton too, which is
    // the first thing a reader would otherwise get wrong by copying it.
    expect(hub.search('hello').map((t) => t.name)).toContain('my::hello')
    await expect(hub.call('my::hello', { who: 'x' })).rejects.toThrow(/tool::load/)

    await hub.load(['my::hello'])
    const out = await hub.call('my::hello', { who: 'world' })
    expect(out.content.map((c) => c.text).join('')).toBe('hello, world')

    res.dispose()
    expect(hub.search('hello')).toEqual([])
  })
})

/**
 * The plugin loader — the contract a plugin file is written against.
 *
 * A plugin is a `.mjs` in the user's config directory whose default export is
 * called once with the plugin API. Two properties matter more than the happy
 * path, because a plugin is third-party code running inside the CLI:
 *
 *   · one bad plugin costs ONLY itself. A file that throws on import, exports the
 *     wrong thing, or explodes while mounting must leave the other plugins and
 *     the boot intact — a plugin directory that can make the CLI unstartable is a
 *     worse bug than any plugin.
 *   · nothing is left half-mounted. A plugin that claimed a surface and then
 *     threw gets that surface taken back down: a pane pointing at a render that
 *     does not exist is worse than no pane.
 */
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPlugins } from '../src/plugin/loader.js'
import type { PluginHost } from '../src/plugin/host.js'
import type { MountRequest, PluginLifecycle } from '../src/plugin/model.js'
import type { ServerRow } from '../src/plugin/model.js'

/** A host that records what plugins asked for, without a reducer behind it. */
function spyHost() {
  const mounted: MountRequest[] = []
  const statuses: Array<{ uiId: string; lifecycle: PluginLifecycle; pids?: number[] }> = []
  const unmounted: string[] = []
  const host: PluginHost = {
    mount: (req) => void mounted.push(req),
    status: (uiId, lifecycle, pids) => void statuses.push({ uiId, lifecycle, pids }),
    unmount: (uiId) => void unmounted.push(uiId),
    open: () => {},
    close: () => {},
    closeOf: () => () => {},
  }
  return { host, mounted, statuses, unmounted }
}

/**
 * A plugin directory OUTSIDE the repo, but still tilde-free and inside the
 * bundler's root.
 *
 * `os.tmpdir()` here is `C:\Users\ADMINI~1\AppData\Local\Temp` — an 8.3 path.
 * `pathToFileURL` encodes that tilde as `%7E`, which node decodes and Vite's
 * dynamic-import handler does not, so the plugin import fails in a way that looks
 * like a loader bug and is not one. `node_modules/` is gitignored, always present
 * in a test run, and has no tilde.
 */
const TMP_ROOT = join(process.cwd(), 'node_modules', '.waw-plugins-test')

function pluginDir(files: Record<string, string>): string {
  mkdirSync(TMP_ROOT, { recursive: true })
  const dir = mkdtempSync(join(TMP_ROOT, 'p-'))
  writeTree(dir, files)
  return dir
}

/** Write files into a plugin root, creating subdirectories as needed. */
function writeTree(dir: string, files: Record<string, string>): void {
  for (const [name, body] of Object.entries(files)) {
    const full = join(dir, name)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, body)
  }
}

const deps = (host: PluginHost, dir: string) => ({
  dir,
  host,
  servers: (): ServerRow[] => [],
  addServer: async () => ({ ok: true }),
})

describe('loading a plugin directory', () => {
  it('calls each plugin with an api that names it', async () => {
    const { host, mounted } = spyHost()
    const dir = pluginDir({
      'hello.plugin.mjs': `export default (api) => {
        api.mount({ uiId: 'hello.panel', plugin: api.name, title: 'hello', slot: 'panel', lifecycle: 'boot', pids: [], render: () => null })
      }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual(['hello'])
    expect(res.failed).toEqual([])
    expect(mounted).toHaveLength(1)
    // The api carries the plugin's own name, so a plugin can label itself
    // without being told it.
    expect(mounted[0]).toMatchObject({ uiId: 'hello.panel', plugin: 'hello', slot: 'panel' })
  })

  it('is simply "no plugins" when the directory does not exist', async () => {
    // The normal first-run state, not an error.
    const { host } = spyHost()
    const res = await loadPlugins(deps(host, join(TMP_ROOT, 'not-installed')))
    expect(res).toMatchObject({ loaded: [], failed: [] })
  })

  it("ignores everything that is not a .plugin.mjs — including a plugin's helper", async () => {
    // The case that forced the marker: a plugin ships its MCP server next to
    // itself. Reporting that server as a broken PLUGIN was both wrong and noisy.
    const { host } = spyHost()
    const dir = pluginDir({
      'notes.txt': 'not a plugin',
      'README.md': '# hi',
      'echo-mcp-server.mjs': 'process.stdin.on("data", () => {})',
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual([])
    expect(res.failed).toEqual([])
  })

  it('still fails loudly for a marked plugin whose export is wrong', async () => {
    // The other half of the trade: skipping invalid files silently would hide a
    // real plugin with a typo in its export.
    const { host } = spyHost()
    const dir = pluginDir({ 'typo.plugin.mjs': 'export default { not: "a function" }' })
    const res = await loadPlugins(deps(host, dir))
    expect(res.failed.map((f) => f.file)).toEqual(['typo.plugin.mjs'])
  })
})

describe('a plugin package', () => {
  /** A directory carrying `plugin.json`, whose entry imports a sibling helper. */
  const packageFiles = (suffix: string): Record<string, string> => ({
    'pkg/plugin.json': JSON.stringify({ entry: './index.mjs' }),
    'pkg/helper.mjs': `export const title = 'from helper'`,
    'pkg/index.mjs': `import { title } from './helper.mjs'
      const suffix = '${suffix}'
      export default (api) => {
        api.mount({ uiId: 'pkg.panel', plugin: api.name, title: title + ' ' + suffix, slot: 'panel', lifecycle: 'boot', pids: [], render: () => null })
      }`,
  })

  it('loads a directory with plugin.json, named after the directory', async () => {
    const { host, mounted } = spyHost()
    const dir = pluginDir(packageFiles('v1'))
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual(['pkg'])
    expect(res.failed).toEqual([])
    // The entry's relative import resolved — that is the reason the package form
    // exists at all.
    expect(mounted[0]).toMatchObject({ plugin: 'pkg', title: 'from helper v1' })
    // `file` is a path the loader later joins, so it carries the platform's
    // separator (a package entry is `pkg/index.mjs` on POSIX, `pkg\index.mjs` on
    // Windows) rather than a hard-coded forward slash.
    expect(res.control.list()).toMatchObject([{ name: 'pkg', file: join('pkg', 'index.mjs') }])
  })

  it('refuses an entry that points outside the package', async () => {
    // A manifest is data written by the plugin author; `../` must not turn a
    // plugin directory into a way to load any file on disk.
    const { host } = spyHost()
    const dir = pluginDir({
      'outside.mjs': 'export default () => {}',
      'escape/plugin.json': JSON.stringify({ entry: '../outside.mjs' }),
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual([])
    expect(res.failed).toEqual([])
  })

  it('prefers a plain .plugin.mjs over a directory of the same name', async () => {
    const { host, mounted } = spyHost()
    const dir = pluginDir({
      ...packageFiles('package'),
      'pkg.plugin.mjs': `export default (api) => {
        api.mount({ uiId: 'file.panel', plugin: api.name, title: 'from file', slot: 'panel', lifecycle: 'boot', pids: [], render: () => null })
      }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual(['pkg'])
    expect(mounted[0]).toMatchObject({ uiId: 'file.panel', title: 'from file' })
  })

  it('reloads the entry in place, so its sibling imports still resolve', async () => {
    const { host, mounted } = spyHost()
    const dir = pluginDir(packageFiles('v1'))
    const res = await loadPlugins(deps(host, dir))
    writeFileSync(join(dir, 'pkg', 'index.mjs'), packageFiles('v2')['pkg/index.mjs']!)
    expect(await res.control.reload('pkg')).toEqual({ ok: true })
    expect(mounted.at(-1)).toMatchObject({ title: 'from helper v2' })
  })
})

describe('a plugin that fails costs only itself', () => {
  it('keeps loading the others, and says which file and why', async () => {
    const { host, mounted } = spyHost()
    const dir = pluginDir({
      'a-good.plugin.mjs': `export default (api) => api.mount({ uiId: 'good', plugin: 'a-good', title: 'g', slot: 'topbar', lifecycle: 'active', pids: [], render: () => null })`,
      'b-broken.plugin.mjs': `throw new Error('module blew up on import')`,
      'c-wrong-shape.plugin.mjs': `export default 42`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual(['a-good'])
    expect(res.failed.map((f) => f.file)).toEqual([
      'b-broken.plugin.mjs',
      'c-wrong-shape.plugin.mjs',
    ])
    expect(res.failed[0]!.error).toMatch(/module blew up/)
    expect(res.failed[1]!.error).toMatch(/default export/)
    expect(mounted).toHaveLength(1)
  })

  it('takes back a surface a plugin claimed before it threw', async () => {
    // Otherwise the pane survives, pointing at a render that was never usable.
    const { host, mounted, unmounted } = spyHost()
    const dir = pluginDir({
      'half.plugin.mjs': `export default (api) => {
        api.mount({ uiId: 'half.panel', plugin: 'half', title: 'h', slot: 'panel', lifecycle: 'boot', pids: [], render: () => null })
        throw new Error('died after mounting')
      }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual([])
    expect(mounted.map((m) => m.uiId)).toEqual(['half.panel'])
    expect(unmounted).toEqual(['half.panel'])
  })

  it('reports a rejection the same way as a throw', async () => {
    const { host } = spyHost()
    const dir = pluginDir({
      'async-bad.plugin.mjs': `export default async () => { throw new Error('async boom') }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.failed[0]).toMatchObject({ file: 'async-bad.plugin.mjs' })
    expect(res.failed[0]!.error).toMatch(/async boom/)
  })
})

describe('disposing what was loaded', () => {
  it('runs each plugin teardown and unmounts every surface', async () => {
    // A plugin that leaves a timer behind keeps the process alive after quit.
    const { host, unmounted } = spyHost()
    const dir = pluginDir({
      'keeper.plugin.mjs': `export default (api) => {
        globalThis.__torn = false
        api.mount({ uiId: 'keeper.panel', plugin: 'keeper', title: 'k', slot: 'panel', lifecycle: 'active', pids: [], render: () => null })
        return () => { globalThis.__torn = true }
      }`,
    })
    const res = await loadPlugins(deps(host, dir))
    res.dispose()
    expect(globalThis.__torn).toBe(true)
    expect(unmounted).toEqual(['keeper.panel'])
  })

  it('does not let one plugin teardown stop the next', async () => {
    const { host } = spyHost()
    const dir = pluginDir({
      'a-throws.plugin.mjs': `export default () => () => { throw new Error('teardown boom') }`,
      'b.plugin.mjs': `export default () => { globalThis.__bTorn = false; return () => { globalThis.__bTorn = true } }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(() => res.dispose()).not.toThrow()
    expect(globalThis.__bTorn).toBe(true)
  })

  it('takes back the servers a plugin declared, on top of its stages', async () => {
    // The invisible half: a plugin whose panel is gone looks unloaded while its
    // tool servers keep answering. The host does this, not the plugin's own
    // cleanup, for the same reason stages are the host's job.
    const { host } = spyHost()
    const dir = pluginDir({
      'brings-stuff.plugin.mjs': `export default () => () => {}`,
    })
    const dropped: string[] = []
    const stages: string[] = []
    const res = await loadPlugins({
      ...deps(host, dir),
      removeStages: (n) => void stages.push(n),
      removeServers: (n) => void dropped.push(n),
    })
    res.dispose()
    expect(stages).toEqual(['brings-stuff'])
    expect(dropped).toEqual(['brings-stuff'])
  })
})

describe('a plugin is a thing you can switch off', () => {
  /**
   * A plugin that records that its top level ran.
   *
   * The point of every "off" assertion below is that a switched-off plugin's
   * CODE does not run — not that it runs and then declines to draw. A plugin is
   * third-party code, so importing it to ask whether it should be imported would
   * defeat the switch entirely.
   */
  const marks = (name: string) =>
    `globalThis.__ran_${name} = true; export default (api) => {
       api.mount({ uiId: '${name}.panel', plugin: '${name}', title: 't', slot: 'panel', lifecycle: 'active', pids: [], render: () => null })
     }`

  it('does not import a plugin the user switched off', async () => {
    const { host } = spyHost()
    const dir = pluginDir({ 'off.plugin.mjs': marks('off') })
    const res = await loadPlugins({ ...deps(host, dir), disabled: ['off'] })
    expect(res.disabled).toEqual(['off'])
    expect(res.loaded).toEqual([])
    expect(res.failed).toEqual([])
    // The assertion the whole design turns on.
    expect((globalThis as Record<string, unknown>).__ran_off).toBeUndefined()
  })

  it('still reports it, so the switch has something to turn back on', async () => {
    // A disabled plugin mounts nothing and starts nothing, so this list is the
    // ONLY place it exists. Without it, `d` would delete the row it acted on.
    const { host } = spyHost()
    const dir = pluginDir({ 'off.plugin.mjs': marks('off'), 'on.plugin.mjs': marks('on') })
    const res = await loadPlugins({ ...deps(host, dir), disabled: ['off'] })
    expect(res.control.list()).toEqual([
      { name: 'off', file: 'off.plugin.mjs', dir, state: 'disabled' },
      { name: 'on', file: 'on.plugin.mjs', dir, state: 'loaded' },
    ])
  })

  it('loads one that was off, from the file', async () => {
    const { host, mounted } = spyHost()
    const dir = pluginDir({ 'off.plugin.mjs': marks('off') })
    const res = await loadPlugins({ ...deps(host, dir), disabled: ['off'] })
    expect(await res.control.enable('off')).toEqual({ ok: true })
    expect(res.control.list()[0]).toMatchObject({ state: 'loaded' })
    expect(mounted.map((m) => m.uiId)).toEqual(['off.panel'])
  })

  it('unloads one: its UI, its stages, its servers, and its own teardown', async () => {
    // The four things a plugin can leave behind. Missing any one of them leaves
    // the program holding something it cannot explain — which is why the loader
    // does the first three itself rather than trusting the plugin's cleanup.
    const { host, mounted, unmounted } = spyHost()
    const dir = pluginDir({
      'p.plugin.mjs': `export default (api) => {
        globalThis.__torn = false
        api.mount({ uiId: 'p.panel', plugin: 'p', title: 't', slot: 'panel', lifecycle: 'active', pids: [], render: () => null })
        return () => { globalThis.__torn = true }
      }`,
    })
    const stages: string[] = []
    const servers: string[] = []
    const res = await loadPlugins({
      ...deps(host, dir),
      removeStages: (n) => void stages.push(n),
      removeServers: (n) => void servers.push(n),
    })
    expect(mounted).toHaveLength(1)
    expect(await res.control.disable('p')).toEqual({ ok: true })
    expect(globalThis.__torn).toBe(true)
    expect(unmounted).toEqual(['p.panel'])
    expect(stages).toEqual(['p'])
    expect(servers).toEqual(['p'])
    expect(res.control.list()[0]).toMatchObject({ state: 'disabled' })
  })

  it('re-reads the file on reload, so an edit lands without a restart', async () => {
    // The reason `reload` cannot just re-run the cached module: a plugin lives in
    // a directory the user is meant to edit, and `import()` would hand back the
    // old one — a reload that looks like it worked and changed nothing.
    const { host, mounted, unmounted } = spyHost()
    const dir = pluginDir({
      'edit.plugin.mjs': `export default (api) => api.mount({ uiId: 'v1', plugin: 'edit', title: 'v1', slot: 'panel', lifecycle: 'active', pids: [], render: () => null })`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(mounted.map((m) => m.uiId)).toEqual(['v1'])

    writeFileSync(
      join(dir, 'edit.plugin.mjs'),
      `export default (api) => api.mount({ uiId: 'v2', plugin: 'edit', title: 'v2', slot: 'panel', lifecycle: 'active', pids: [], render: () => null })`,
    )
    expect(await res.control.reload('edit')).toEqual({ ok: true })
    // The old surface is GONE and the new one is up: a reload that only added
    // would leave two panes claiming the same plugin.
    expect(unmounted).toEqual(['v1'])
    expect(mounted.map((m) => m.uiId)).toEqual(['v1', 'v2'])
    // The re-read writes a sibling copy to defeat the module cache. It must not
    // still be there: this is the user's own plugin directory, and leaving files
    // in it — even ones the loader ignores — is being a bad guest.
    expect(readdirSync(dir).filter((f) => f.includes('.reload-'))).toEqual([])
  })

  it('reports a plugin that fails on reload as failed, and keeps the surface down', async () => {
    const { host, unmounted } = spyHost()
    const dir = pluginDir({ 'edit.plugin.mjs': marks('edit') })
    const res = await loadPlugins(deps(host, dir))
    writeFileSync(join(dir, 'edit.plugin.mjs'), `throw new Error('broke it')`)
    const out = await res.control.reload('edit')
    expect(out).toMatchObject({ ok: false })
    expect(out.reason).toMatch(/broke it/)
    expect(res.control.list()[0]).toMatchObject({ state: 'failed', reason: 'broke it' })
    expect(unmounted).toEqual(['edit.panel'])
    // `res.failed` is the BOOT report and stays a snapshot of it — a plugin that
    // broke later is answered by `control.list()`, which is the live truth the
    // registry draws. Re-reporting it here would give the same fact two homes.
    expect(res.failed).toEqual([])
  })

  it('refuses to reload what is off, and names the key that does', async () => {
    // Off is not a thing to reload — the file is not in force. A dead key would
    // leave the user pressing it, so the refusal points at the working one.
    const { host } = spyHost()
    const dir = pluginDir({ 'off.plugin.mjs': marks('off') })
    const res = await loadPlugins({ ...deps(host, dir), disabled: ['off'] })
    const out = await res.control.reload('off')
    expect(out).toMatchObject({ ok: false })
    expect(out.reason).toMatch(/is off/)
    expect(out.reason).toMatch(/d loads it/)
  })

  it('refuses a name it does not know, and a switch that is already where asked', async () => {
    const { host } = spyHost()
    const dir = pluginDir({ 'p.plugin.mjs': marks('p') })
    const res = await loadPlugins(deps(host, dir))
    expect(await res.control.enable('nope')).toMatchObject({ ok: false })
    expect((await res.control.enable('nope')).reason).toMatch(/no plugin named/)
    // Already loaded / already off: both are answers, not accidents — reporting
    // them keeps the caller from believing a no-op was a change.
    expect(await res.control.enable('p')).toMatchObject({ ok: false })
    expect(await res.control.disable('p')).toEqual({ ok: true })
    expect(await res.control.disable('p')).toMatchObject({ ok: false })
  })

  it('disposes only what is still loaded', async () => {
    const { host, unmounted } = spyHost()
    const dir = pluginDir({ 'a.plugin.mjs': marks('a'), 'b.plugin.mjs': marks('b') })
    const res = await loadPlugins(deps(host, dir))
    await res.control.disable('a')
    res.dispose()
    // `a` was already taken down; disposing again must not unmount it twice,
    // which would look like a plugin the host cannot account for.
    expect(unmounted).toEqual(['a.panel', 'b.panel'])
  })
})

describe('the api a plugin is handed', () => {
  it('exposes the UI kit, so a plugin file needs no imports', async () => {
    // The contract is WHICH primitives are there, not what JS type ink gives
    // them: `Box` is a forwardRef object in ink 7, so asserting `function` would
    // be asserting an implementation detail of the UI library.
    const { host } = spyHost()
    const dir = pluginDir({
      'kit.plugin.mjs': `export default (api) => {
        globalThis.__kit = Object.keys(api.ui).sort()
      }`,
    })
    await loadPlugins(deps(host, dir))
    expect(globalThis.__kit).toEqual(['Box', 'Text', 'h', 'useEffect', 'useRef', 'useState'])
  })

  it('exposes the server list and the ability to declare one', async () => {
    const { host } = spyHost()
    const seen: unknown[] = []
    const dir = pluginDir({
      'decl.plugin.mjs': `export default async (api) => {
        globalThis.__servers = api.servers()
        globalThis.__declared = await api.addServer({ id: 'x', name: 'x', transport: 'stdio', command: 'node', autoLoad: true })
      }`,
    })
    const base = deps(host, dir)
    const res = await loadPlugins({
      ...base,
      servers: () => {
        seen.push(1)
        return []
      },
      addServer: async (draft) => {
        globalThis.__draft = draft
        return { ok: true }
      },
    })
    expect(res.loaded).toEqual(['decl'])
    expect(globalThis.__draft).toMatchObject({ id: 'x', command: 'node', autoLoad: true })
  })

  it('stamps the declaring plugin on a server, so unload can take it back', async () => {
    // The loader knows which FILE it is calling; the plugin does not name itself.
    // If it did, a plugin could claim a server belonged to someone else and
    // unloading that someone else would remove it.
    const { host } = spyHost()
    const dir = pluginDir({
      'owner.plugin.mjs': `export default async (api) => {
        await api.addServer({ id: 'mine', name: 'mine', transport: 'stdio', command: 'node' })
      }`,
    })
    let seen: Record<string, unknown> | undefined
    await loadPlugins({
      ...deps(host, dir),
      addServer: async (draft) => {
        seen = draft
        return { ok: true }
      },
    })
    expect(seen).toMatchObject({ id: 'mine', declaredBy: 'owner' })
  })

  it('hands each plugin its own tool handle, named by the plugin', async () => {
    const { host } = spyHost()
    const dir = pluginDir({
      'a.plugin.mjs': `export default (api) => {
        globalThis.__aRegistered = api.tools.register({ name: 'a_tool' }, () => 'a')
        globalThis.__aNames = api.tools.names()
      }`,
      'b.plugin.mjs': `export default (api) => {
        globalThis.__bNames = api.tools.names()
      }`,
    })
    const seen: string[] = []
    const res = await loadPlugins({
      ...deps(host, dir),
      tools: (name) => {
        seen.push(name)
        return {
          register: () => ({ ok: true }),
          unregister: () => ({ ok: true }),
          names: () => [`from:${name}`],
        }
      },
    })
    expect(res.loaded).toEqual(['a', 'b'])
    // Per plugin, in load order — a shared handle could not answer "whose tool
    // is this", which is what unloading has to know.
    expect(seen).toEqual(['a', 'b'])
    expect(globalThis.__bNames).toEqual(['from:b'])
    expect(globalThis.__aNames).toEqual(['from:a'])
  })

  it('refuses a tool registration when this host has no ecosystem', async () => {
    // The EMPTY handle, and it must say why rather than look like it worked.
    const { host } = spyHost()
    const dir = pluginDir({
      'lonely.plugin.mjs': `export default (api) => {
        globalThis.__tool = api.tools.register({ name: 'x' }, () => 'x')
      }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual(['lonely'])
    expect(globalThis.__tool).toMatchObject({ ok: false })
    expect((globalThis.__tool as { reason: string }).reason).toMatch(/no plugin ecosystem/)
  })

  it('scanSlash reads a slash export without re-running the factory', async () => {
    const { host } = spyHost()
    const dir = pluginDir({
      'notes.plugin.mjs': `
        let calls = 0
        export default () => { calls += 1; globalThis.__slashCalls = calls }
        export const slash = [{ name: 'note', description: '记一条', run() { return 'ok' } }]
      `,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual(['notes'])
    expect(globalThis.__slashCalls).toBe(1)
    const report = await res.control.scanSlash()
    expect(globalThis.__slashCalls).toBe(1)
    expect(report.commands).toEqual([{ plugin: 'notes', name: 'note', description: '记一条' }])
    expect(report.rejected).toEqual([])
  })
})

/**
 * The two services the loader supplies itself — `store` and `timers` — plus the
 * prompt-section bookkeeping around the host's handle.
 *
 * They are tested through a REAL plugin file because that is the only place the
 * contract exists: a plugin file has no `node_modules`, so the loader must hand
 * over state and scheduling as values that actually work, and must take them back
 * on unload even when the plugin forgot.
 */
describe('the primitives the loader supplies itself', () => {
  /** A prompt handle the host would normally own, recording what it was given. */
  function promptSpy() {
    const sections: Record<string, string> = {}
    return {
      sections,
      handle: {
        section: (id: string, text: string | null) => {
          if (text === null) delete sections[id]
          else sections[id] = text
          return { ok: true }
        },
        sections: () => ({ ...sections }),
      },
    }
  }

  it('persists api.store in the plugin directory, across a reload', async () => {
    const { host } = spyHost()
    const dir = pluginDir({
      'keeper.plugin.mjs': `export default async (api) => {
        const n = (await api.store.get('n')) ?? 0
        await api.store.set('n', n + 1)
      }`,
    })
    const prompt = promptSpy()
    const services = () => ({ prompt: prompt.handle })
    const res = await loadPlugins({ ...deps(host, dir), services })

    // A reload re-runs the factory in the same directory: if state lived only in
    // process memory the second run would see nothing.
    expect((await res.control.reload('keeper')).ok).toBe(true)
    const { readFileSync } = await import('node:fs')
    const saved = JSON.parse(readFileSync(join(dir, '.state', 'keeper.json'), 'utf8')) as {
      n: number
    }
    expect(saved.n).toBe(2)
  })

  it('withdraws the prompt sections a plugin contributed when it is switched off', async () => {
    const { host } = spyHost()
    const dir = pluginDir({
      'rules.plugin.mjs': `export default (api) => {
        api.prompt.section('rules', 'be brief')
      }`,
    })
    const prompt = promptSpy()
    const services = () => ({ prompt: prompt.handle })
    const res = await loadPlugins({ ...deps(host, dir), services })
    expect(prompt.sections).toEqual({ rules: 'be brief' })

    // No teardown was returned: the loader still has to take the instructions
    // back, or the model keeps following text whose author is gone.
    await res.control.disable('rules')
    expect(prompt.sections).toEqual({})
  })

  it('clears a plugin timer when the plugin is switched off', async () => {
    const { host, statuses } = spyHost()
    const dir = pluginDir({
      'ticker.plugin.mjs': `export default (api) => {
        api.timers.interval(() => api.status('ticker.tick', 'active'), 10)
      }`,
    })
    const res = await loadPlugins(deps(host, dir))
    await new Promise((r) => setTimeout(r, 55))
    expect(statuses.length).toBeGreaterThan(0)

    await res.control.disable('ticker')
    const after = statuses.length
    await new Promise((r) => setTimeout(r, 55))
    expect(statuses.length).toBe(after)
  })

  it('passes the host event stream through, and an unsubscribe back', async () => {
    const { host } = spyHost()
    const dir = pluginDir({
      'listener.plugin.mjs': `export default (api) => {
        globalThis.__off = typeof api.events.on('block', (e) => { globalThis.__saw = e })
        globalThis.__llm = api.llm.info()
        globalThis.__session = api.session.info()
      }`,
    })
    const res = await loadPlugins({
      ...deps(host, dir),
      services: () => ({
        events: { on: () => () => {} },
        llm: () => ({ model: 'm1' }),
        session: () => ({ sessionId: 's1', messages: 0 }),
      }),
    })
    expect(res.loaded).toEqual(['listener'])
    expect(globalThis.__off).toBe('function')
    expect(globalThis.__llm).toEqual({ model: 'm1' })
    expect(globalThis.__session).toEqual({ sessionId: 's1', messages: 0 })
  })
})

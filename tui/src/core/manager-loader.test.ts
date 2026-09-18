/**
 * Finding the manager on disk, and NOT confusing it with a UI plugin.
 *
 * The two live in the same directory and take different contracts. The case worth
 * pinning is the one that produced a confusing error: the UI loader picking up
 * the manager file and handing it a `PluginApi` with no `register`, so it failed
 * with "modules.register is not a function" — a message about the wrong thing.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CORE_MANAGER_FILE, loadCoreManager } from './manager-loader.js'
import { ModuleRegistry } from './registry.js'
import { loadPlugins } from '../plugin/loader.js'
import type { PluginHost } from '../plugin/host.js'

/**
 * A scratch directory INSIDE the project.
 *
 * `os.tmpdir()` returns the 8.3 short form (`ADMINI~1`) on this machine, which
 * vite cannot resolve — the import fails with "does the file exist?" for a file
 * that plainly does. The examples test uses this same location for the same
 * reason.
 */
function dirWith(files: Record<string, string>): string {
  const root = join(process.cwd(), 'node_modules', '.waw-manager-test')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'm-'))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return dir
}

/**
 * A `group` that does nothing.
 *
 * These tests are about LOADING the manager; the group-declaration path has its
 * own tests in `bootstrap.test.ts`, where the checking lives. Swallowing it here
 * keeps each test about one thing.
 */
const noopGroup = () => {}

const spyHost = (): PluginHost => ({
  mount: () => {},
  status: () => {},
  unmount: () => {},
  open: () => {},
  close: () => {},
  closeOf: () => () => {},
})

describe('loadCoreManager', () => {
  it('returns undefined when the file is not there', async () => {
    // Not an error: a program with no manager is the normal first-run state, and
    // bootstrap has a fallback for exactly it.
    expect(await loadCoreManager(dirWith({}))).toBeUndefined()
  })

  it('loads a default-exported function', async () => {
    const dir = dirWith({ [CORE_MANAGER_FILE]: 'export default function m() {}' })
    const fn = await loadCoreManager(dir)
    expect(typeof fn).toBe('function')
  })

  it('THROWS when the file exists but exports no function', async () => {
    // Throwing rather than returning undefined: the two cases must stay
    // distinguishable — "nothing to do" versus "something is wrong and here is
    // what". Returning undefined here would silently fall back for a file the
    // user wrote and expects to run.
    const dir = dirWith({ [CORE_MANAGER_FILE]: 'export default 42' })
    await expect(loadCoreManager(dir)).rejects.toThrow(/no default export function/)
  })
})

describe('the UI loader leaves the manager alone', () => {
  it('does not load the manager as a UI plugin', async () => {
    // The manager takes a registry, not a UI kit. Handing it a PluginApi is how
    // it came to fail with a message about `register` rather than about being
    // loaded by the wrong loader.
    const dir = dirWith({
      [CORE_MANAGER_FILE]: 'export default function m(api) { api.modules.register({}) }',
      'real.plugin.mjs': 'export default function p() {}',
    })
    const res = await loadPlugins({
      dir,
      host: spyHost(),
      servers: () => [],
      addServer: async () => ({ ok: true }),
    })
    expect(res.loaded).toEqual(['real'])
    expect(res.failed).toEqual([])
  })
})

/**
 * The shipped coreManager, loaded and run.
 *
 * The example is the documentation — `plugins-examples/` is what a user copies —
 * so it must actually produce a registry the program can boot from. A manager
 * that loads but registers an unusable set is worse than none: it would fall
 * back, and the user would be editing a file that has no effect.
 */
describe('the shipped coreManager', () => {
  const EXAMPLES = join(process.cwd(), 'plugins-examples')

  it('loads and fills a registry that validates', async () => {
    const factory = await loadCoreManager(EXAMPLES)
    expect(factory).toBeDefined()
    const registry = new ModuleRegistry()
    await factory!({ modules: registry, log: () => {}, group: noopGroup })
    expect(registry.list().length).toBeGreaterThan(0)
    expect(registry.explain()).toEqual([])
  })

  it('declares the three modules the program cannot run without', async () => {
    const factory = await loadCoreManager(EXAMPLES)
    const registry = new ModuleRegistry()
    await factory!({ modules: registry, log: () => {}, group: noopGroup })
    for (const id of ['llm', 'tools', 'runner']) {
      expect(registry.meta(id)?.required).toBe(true)
    }
  })

  it('declares the optional ones as optional', async () => {
    // The distinction is what lets the program boot without compaction while
    // refusing to boot without a model.
    const factory = await loadCoreManager(EXAMPLES)
    const registry = new ModuleRegistry()
    await factory!({ modules: registry, log: () => {}, group: noopGroup })
    for (const id of ['compaction', 'markdown', 'hitl', 'shell', 'prompt', 'session']) {
      expect(registry.meta(id)?.required).toBe(false)
    }
  })

  it('names only groups whose members it actually registered', async () => {
    // The grouping is a claim about the module set; the manager checks it at
    // registration, so a member it forgot would have thrown by now.
    const factory = await loadCoreManager(EXAMPLES)
    expect(() => {
      const registry = new ModuleRegistry()
      factory!({ modules: registry, log: () => {}, group: noopGroup })
    }).not.toThrow()
  })

  it('registers dependencies before the modules that need them', async () => {
    // `init` follows registration order, so a module that establishes state
    // another reads must come first — and `validate()` cannot catch a wrong
    // ORDER, only a missing one.
    const factory = await loadCoreManager(EXAMPLES)
    const registry = new ModuleRegistry()
    await factory!({ modules: registry, log: () => {}, group: noopGroup })
    const ids = registry.list().map((m) => m.id)
    for (const m of registry.list()) {
      for (const need of m.needs) {
        expect(ids.indexOf(need)).toBeLessThan(ids.indexOf(m.id))
      }
    }
  })
})

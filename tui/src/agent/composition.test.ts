import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createComposition, matchesToolPattern } from './composition.js'
import { createEchoLlm } from './echo-llm.js'
import type { AppConfig } from '../config/index.js'
import { ModuleRegistry } from '../core/registry.js'
import type { TreePort } from './desktop-ports/types.js'
import { localWorkspace, setSessionWorkspace } from './session-workspace.js'

const cfg: AppConfig = {
  workspaceRoot: process.cwd(),
  // A real directory: a full turn reaches the `observability` mechanism, which
  // writes `<configDir>/runs/<session>.jsonl`. A literal like 'D:/cfg' becomes a
  // directory named `D:` inside the repo when the suite runs on Linux.
  configDir: mkdtempSync(join(tmpdir(), 'waw-tui-composition-')),
  skillsDir: mkdtempSync(join(tmpdir(), 'waw-tui-skills-')),
  llm: {
    apiKey: undefined,
    baseUrl: undefined,
    model: 'gpt-4o-mini',
    wireFormat: 'openai_chat',
    temperature: 0.7,
    reasoningEffort: 'off',
    contextTokens: 128_000,
  },
  shellPolicy: { whitelist: [], blacklist: ['del /s /q *'] },
  toolBlacklist: [],
  tasks: { foregroundMs: 120_000, maxMs: 1_800_000 },
  plugins: { storePath: '/tmp/plugins.json', autoLoad: [], servers: [], disabledPlugins: [] },
}

describe('createComposition', () => {
  it('advertises the tree pack only for a session bound to a node-tree project', () => {
    const treeRoot = mkdtempSync(join(tmpdir(), 'waw-tree-project-'))
    mkdirSync(join(treeRoot, '.bdynd'))
    writeFileSync(join(treeRoot, '.bdynd', 'config.json'), '{}')
    const plainRoot = mkdtempSync(join(tmpdir(), 'waw-plain-project-'))
    setSessionWorkspace('tree-session', localWorkspace(treeRoot))
    setSessionWorkspace('plain-session', localWorkspace(plainRoot))

    const tree = {
      isNodeTree: (root: string) => root === treeRoot,
      available: () => true,
      unavailableReason: () => '',
    } as unknown as TreePort
    const c = createComposition({ ...cfg, workspaceRoot: plainRoot }, { mode: 'desktop', tree })
    const forTree = c.toolsFor('tree-session').map((t) => t.function.name)
    const forPlain = c.toolsFor('plain-session').map((t) => t.function.name)
    expect(forTree).toContain('cmd::tree::status')
    expect(forTree).toContain('cmd::tree::merge')
    expect(forPlain).not.toContain('cmd::tree::status')
  })

  it('registers the 5 built-in tools', () => {
    const c = createComposition(cfg)
    const names = c.registry.list().map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'shell::exec',
        'fs::read_file',
        'fs::write_file',
        'misc::echo',
        'misc::ask_human',
      ]),
    )
  })

  it('exposes the built-in tools as OpenAI schema', () => {
    const c = createComposition(cfg)
    const names = c.toolsOpenAi().map((t) => t.function.name)
    // The 5 built-ins the kernel has always had…
    for (const n of [
      'shell::exec',
      'fs::read_file',
      'fs::write_file',
      'misc::echo',
      'misc::ask_human',
    ]) {
      expect(names, n).toContain(n)
    }
    // …plus the two that reach the EXTERNAL catalogue. They are built-in because
    // reaching an external tool must not itself require one.
    expect(names).toContain('tool::search')
    expect(names).toContain('tool::load')
    // …and the ecosystem's own help, built-in for the same reason: a plugin that
    // failed to load cannot explain why it failed.
    expect(names).toContain('plugin::help')
    // The scheduler, subagent, memory and workflow are bundled MECHANISMS:
    // registered by their plugins before this surface is built. Their schemas are
    // on-demand (that is the context budget), so the assertion for those is
    // REGISTRATION, not advertisement — and `cmd::scheduler` is one of the packs
    // the discovery rule names by hand.
    const registered = new Set(c.registry.list().map((t) => t.name))
    expect(registered.has('cmd::scheduler')).toBe(true)
    expect(names).toContain('cmd::subagent')
    expect(names).toContain('cmd::plan::create')
    expect(names).toContain('cmd::goal::get')
    expect(names).toContain('mem::search_nodes')
    expect(names).toContain('session::set_title')
    expect(registered.has('workflow::run')).toBe(true)
    // Unique names, not a fixed count: a magic number here would have to be
    // edited by every new mechanism, which is exactly the churn it was meant to
    // prevent.
    expect(new Set(names).size).toBe(names.length)
  })

  it('advertises no external tools until one is loaded', () => {
    // The context budget the search/load split exists to protect.
    const c = createComposition(cfg)
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('anything_external')
  })

  it('runs a turn end to end', async () => {
    const c = createComposition(cfg, { llm: createEchoLlm() })
    const ac = new AbortController()
    const types: string[] = []
    for await (const e of c.run({
      prompt: 'hi',
      signal: ac.signal,
      messages: [],
      onHtl: async () => 'no',
    })) {
      types.push(e.type)
    }
    expect(types[0]).toBe('state')
    expect(types[types.length - 1]).toBe('state')
  })
})

/**
 * The composition honouring the module set.
 *
 * Two different moments live here, and conflating them is what broke the shell
 * switch: the PROMPT is assembled once at build time (a prompt that was never
 * put together is not something a mid-session flip could meaningfully change),
 * while a TOOL is offered per advertise (so a module switched off mid-session
 * stops being callable on the next turn). These tests assert through the
 * composition's public surface — `toolsOpenAi()` and `toolGate` — because that
 * is what the model and the `/tools` inventory actually read.
 */
describe('the module set at composition time', () => {
  /**
   * A registry declaring the named modules, with the listed ones off.
   *
   * `owns` mirrors `builtinModules`: the gate is DECLARATIVE now, so a fixture
   * that registered a module but claimed nothing would be a shape the product
   * never builds — an unowned tool is offered by design.
   */
  const registryWith = (off: string[] = [], only: string[] = []) => {
    const r = new ModuleRegistry()
    const owns: Record<string, { tools: string[] } | { promptSections: string[] }> = {
      shell: { tools: ['shell::exec'] },
      prompt: { promptSections: ['agents'] },
    }
    for (const id of only.length > 0 ? only : ['shell', 'prompt', 'markdown', 'compaction']) {
      r.register(
        {
          meta: {
            id,
            required: false,
            summary: id,
            ...(owns[id] ? { owns: owns[id] } : {}),
          },
          api: null,
        },
        !off.includes(id),
      )
    }
    return r
  }

  it('offers the shell tool when the module is on', () => {
    const c = createComposition(cfg, { modules: registryWith() })
    expect(c.toolsOpenAi().map((t) => t.function.name)).toContain('shell::exec')
  })

  it('does NOT OFFER it when the module is off, though it stays registered', () => {
    // The distinction that matters is OFFERED, not registered — and this test
    // used to assert registration, which is why it passed while the feature was
    // broken. `/tools` reads the registry, so a registered-but-hidden tool was
    // still listed: a real terminal showed `/modules` saying `shell off` beside a
    // 7-of-7 inventory naming `shell::exec`.
    //
    // Registered-but-not-offered also keeps the switch REVERSIBLE: flipping the
    // module back on re-advertises the tool on the next turn, where unregistering
    // would have needed a re-registration path that nothing else has.
    const c = createComposition(cfg, { modules: registryWith(['shell']) })
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('shell::exec')
    expect(c.toolGate.offers('shell::exec')).toBe(false)
  })

  it('offers it when NO module system is present', () => {
    // Absent is not off — the same rule the connectors follow. A bare
    // composition must keep every built-in it has always had.
    const c = createComposition(cfg, { modules: new ModuleRegistry() })
    expect(c.registry.list().map((t) => t.name)).toContain('shell::exec')
  })

  it('keeps the other built-ins whatever the shell switch says', () => {
    const c = createComposition(cfg, { modules: registryWith(['shell']) })
    const names = c.registry.list().map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining(['fs::read_file', 'fs::write_file', 'misc::echo', 'misc::ask_human']),
    )
  })

  it('builds the prompt through the connector', () => {
    // With the prompt module off the project block is not injected. Asserted
    // through the connectors the composition exposes, since the assembled prompt
    // itself is closed over by `run`.
    const on = createComposition(cfg, { modules: registryWith() })
    const off = createComposition(cfg, { modules: registryWith(['prompt']) })
    expect(on.connectors.prompt.build('base', 'project')).toBe('base\n\nproject')
    expect(off.connectors.prompt.build('base', 'project')).toBe('base')
  })
})

describe('the extern switch, through the surface', () => {
  const registryWith = (off: string[] = []) => {
    const r = new ModuleRegistry()
    for (const id of ['shell', 'prompt', 'extern', 'tools']) {
      r.register({ meta: { id, required: false, summary: id }, api: null }, !off.includes(id))
    }
    return r
  }

  it('advertises no external tool when the module is off', () => {
    // The connector stands in for the hub at the SURFACE, so this is where the
    // switch has to bite: `tool::search` must not find what `tool::load` cannot
    // admit. Handing the hub over directly would have left the catalogue
    // reachable with the module off — the switch not working.
    const off = createComposition(cfg, { modules: registryWith(['extern']) })
    expect(off.connectors.extern.isLoaded('anything')).toBe(false)
    expect(off.connectors.extern.listLoaded()).toEqual([])
  })

  it('reports the module state honestly either way', () => {
    const on = createComposition(cfg, { modules: registryWith() })
    const off = createComposition(cfg, { modules: registryWith(['extern']) })
    expect(on.connectors.extern.enabled()).toBe(true)
    expect(off.connectors.extern.enabled()).toBe(false)
  })

  it('still composes when the module was never declared', () => {
    // Absent is not off: a bare composition keeps the catalogue reachable.
    const c = createComposition(cfg, { modules: new ModuleRegistry() })
    expect(c.connectors.extern.enabled()).toBe(true)
  })

  it('matches exact tool names and prefix wildcards for AgentDag deny lists', () => {
    expect(matchesToolPattern('workflow::run', ['workflow::*'])).toBe(true)
    expect(matchesToolPattern('workflow', ['workflow::*'])).toBe(false)
    expect(matchesToolPattern('cmd::scheduler', ['cmd::scheduler'])).toBe(true)
    expect(matchesToolPattern('cmd::scheduler::list', ['cmd::scheduler'])).toBe(false)
    expect(matchesToolPattern('shell::exec', ['cmd::subagent', 'cmd::design::*'])).toBe(false)
  })
})

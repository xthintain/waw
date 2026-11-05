/**
 * The acceptance matrix for Phase A: every built-in module can be switched off,
 * and off means exactly one thing changes.
 *
 * Two properties are asserted, and they pull in opposite directions:
 *
 *   · OFF BITES. The capability the module advertises is really gone — the tool is
 *     no longer offered, the prompt section is not injected, the connector refuses
 *     — and it says so rather than looking the same.
 *   · OFF IS NARROW. Nothing else changes. A switch on `prompt` must not take a
 *     plugin's section with it, and `shell` off must leave every other tool
 *     advertised. The old hard-coded gate failed this: there was exactly one tool
 *     name it knew, and every future one would have required editing the kernel.
 *
 * The "all on" case is compared against a composition with NO module system at
 * all. That is the zero-change claim the whole migration rests on: with nothing
 * switched off, the module-aware build must produce the same surface a bare build
 * always did.
 */
import { describe, expect, it } from 'vitest'
import { createComposition } from './composition.js'
import { ModuleRegistry } from '../core/registry.js'
import { builtinModules, MODULE_IDS, type BuiltinModuleDeps } from '../core/modules/builtin.js'
import type { AppConfig } from '../config/index.js'
import type { LlmMessage } from '@waw/llm-compat'
import type { KernelComposition } from './composition.js'

const cfg: AppConfig = {
  stub: true,
  workspaceRoot: process.cwd(),
  configDir: 'D:/cfg',
  skillsDir: 'D:/cfg/skills',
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

/** Every field is only wrapped, never called, so `null` is the honest value. */
const moduleDeps: BuiltinModuleDeps = {
  llm: null,
  registry: null,
  surface: null,
  executor: null,
  compaction: { compact: () => null, count: () => 0 },
  markdown: null,
  extern: null,
  hitl: null,
  shell: null,
  prompt: null,
  session: null,
}

/** A registry holding every built-in, with the named ones switched off. */
function registryOff(off: readonly string[] = []): ModuleRegistry {
  const r = new ModuleRegistry()
  for (const m of builtinModules(moduleDeps)) {
    if (m.meta.required && off.includes(m.meta.id)) {
      throw new Error(`${m.meta.id} is required and cannot be switched off`)
    }
    r.register(m, !off.includes(m.meta.id))
  }
  return r
}

const composed = (off: readonly string[] = []): KernelComposition =>
  createComposition(cfg, { modules: registryOff(off) })

describe('with every module on, the module system changes nothing', () => {
  it('advertises the same tools a bare composition does', () => {
    const bare = createComposition(cfg)
      .toolsOpenAi()
      .map((t) => t.function.name)
    const modular = composed()
      .toolsOpenAi()
      .map((t) => t.function.name)
    expect(modular).toEqual(bare)
  })

  it('has the same pipelines and assembles the same prompt', () => {
    const bare = createComposition(cfg)
    const modular = composed()
    expect(Object.keys(modular.chains())).toEqual(Object.keys(bare.chains()))
    const input = { base: 'BASE', sections: { agents: 'AGENTS' } }
    expect(modular.pipelines.promptBuild.run(input)).toEqual(bare.pipelines.promptBuild.run(input))
  })

  it('keeps the three required modules required', () => {
    const required = builtinModules(moduleDeps)
      .filter((m) => m.meta.required)
      .map((m) => m.meta.id)
    expect(required).toEqual([MODULE_IDS.llm, MODULE_IDS.tools, MODULE_IDS.runner])
  })
})

describe('switching one module off bites exactly where it says', () => {
  it('shell: the tool is not offered, and no other tool is touched', () => {
    const on = composed()
    const off = composed([MODULE_IDS.shell])
    const owner = off.modules.ownerOfTool('shell::exec')
    expect(owner).toBe(MODULE_IDS.shell)
    expect(off.toolGate.offers('shell::exec')).toBe(false)
    expect(on.toolGate.offers('shell::exec')).toBe(true)

    const stillOffered = on
      .toolsOpenAi()
      .map((t) => t.function.name)
      .filter((n) => n !== 'shell::exec')
    for (const name of stillOffered) expect(off.toolGate.offers(name), name).toBe(true)
    expect(off.connectors.shell.enabled()).toBe(false)
  })

  it('prompt: its section is not injected, a plugin section still is', () => {
    const off = composed([MODULE_IDS.prompt])
    const out = off.pipelines.promptBuild.run({
      base: 'BASE',
      sections: { agents: 'AGENTS', plugin_owned: 'PLUGIN' },
    })
    expect(out.prompt).toBe('BASE\n\nPLUGIN')
    expect(off.connectors.prompt.build('BASE', 'AGENTS')).toBe('BASE')
    expect(off.connectors.prompt.enabled()).toBe(false)
  })

  it('compaction: the connector reports off and refuses to compact', () => {
    const off = composed([MODULE_IDS.compaction])
    const msgs: LlmMessage[] = [{ role: 'tool', tool_call_id: 't', content: 'x'.repeat(4000) }]
    expect(off.connectors.compaction.enabled()).toBe(false)
    expect(off.connectors.compaction.compact(msgs, 100)).toBeNull()
    expect(off.connectors.compaction.count(msgs)).toBe(0)
  })

  it('markdown: the text is delivered as it is, not normalized', () => {
    const off = composed([MODULE_IDS.markdown])
    const text = '**not turned into anything here**'
    expect(off.connectors.markdown.enabled()).toBe(false)
    expect(off.connectors.markdown.normalize(text)).toBe(text)
  })

  it('extern: the catalogue is empty and a call is refused with its reason', async () => {
    const off = composed([MODULE_IDS.extern])
    expect(off.connectors.extern.enabled()).toBe(false)
    expect(off.connectors.extern.isLoaded('anything')).toBe(false)
    expect(off.connectors.extern.listLoaded()).toEqual([])
    await expect(off.connectors.extern.call('anything', {})).rejects.toThrow(
      /catalogue is disabled/,
    )
  })

  it('hitl: no approval is required, and the connector says it is off', () => {
    const off = composed([MODULE_IDS.hitl])
    expect(off.connectors.hitl.enabled()).toBe(false)
    expect(off.connectors.hitl.required()).toBe(false)
  })

  it('session: a save reports that it did not persist', () => {
    // The one switch whose "off" would otherwise look like a successful save —
    // which is why the connector returns a verdict instead of nothing.
    const off = composed([MODULE_IDS.session])
    expect(off.connectors.session.enabled()).toBe(false)
    expect(off.connectors.session.save('x')).toMatchObject({ saved: false })
    expect(off.connectors.session.save('x').reason).toMatch(/disabled/)
  })
})

describe('the matrix is complete', () => {
  it('covers every optional built-in module', () => {
    const optional = builtinModules(moduleDeps)
      .filter((m) => !m.meta.required)
      .map((m) => m.meta.id)
      .sort()
    // If a module is added without a case above, this fails: an untested switch
    // is a switch nobody knows is wired.
    expect(optional).toEqual(
      [
        MODULE_IDS.compaction,
        MODULE_IDS.markdown,
        MODULE_IDS.extern,
        MODULE_IDS.hitl,
        MODULE_IDS.shell,
        MODULE_IDS.prompt,
        MODULE_IDS.session,
      ].sort(),
    )
  })

  it('gives every optional module a place to say what it owns', () => {
    // Not every module owns a surface (markdown/session are connectors), but the
    // ones that DO must declare it, or the generic gate cannot see them.
    const rows = Object.fromEntries(
      builtinModules(moduleDeps).map((m) => [m.meta.id, m.meta.owns ?? {}]),
    )
    expect(rows[MODULE_IDS.shell]?.tools).toEqual(['shell::exec'])
    expect(rows[MODULE_IDS.prompt]?.promptSections).toEqual(['agents'])
    expect(rows[MODULE_IDS.prompt]?.pipelines).toEqual(['promptBuild'])
    expect(rows[MODULE_IDS.compaction]?.pipelines).toEqual(['compactionPolicy'])
    expect(rows[MODULE_IDS.hitl]?.pipelines).toEqual(['toolApproval'])
  })
})

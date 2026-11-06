/**
 * The title mechanism: the tool AND the rule that makes the model use it.
 *
 * The regression this covers is behavioural, so the assertion is about what the
 * prompt carries: with 100+ tools advertised, a model kept the raw first user
 * message and never called an optional rename. The section is the part the
 * prompt states; the tool is the part it executes. Both ride one module switch.
 */
import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../../agent/tool-registry.js'
import { ModuleRegistry } from '../../core/registry.js'
import { PluginModuleBridge } from '../../plugin/module-bridge.js'
import type { BundledNested, BundledPlugin } from '../../plugin/bundled.js'
import type { PluginHub } from '../../plugin-hub/hub.js'
import { runBundledPlugins } from '../runner.js'
import { titlePlugin } from './index.js'
import { TITLE_TOOL_NAME } from './tools.js'

const HUB = {} as unknown as PluginHub
const NO_NESTED: BundledNested = async () => ({ ok: false, error: 'no kernel in this test' })
const PATHS = {
  workspaceRoot: '/tmp/waw-w',
  configDir: '/tmp/waw-c',
  skillsDir: '/tmp/waw-c/skills',
}
const NO_SESSION = { setTitle: () => {} }

function run(plugin: BundledPlugin = titlePlugin) {
  const modules = new ModuleRegistry()
  const registry = new ToolRegistry()
  const bridge = new PluginModuleBridge({ registry: modules, chains: () => ({}) })
  const prompts = new Map<string, string>()
  const runtime = runBundledPlugins({
    plugins: [plugin],
    registry,
    moduleBridge: bridge,
    promptSections: prompts,
    llm: () => null,
    hub: HUB,
    paths: PATHS,
    session: NO_SESSION,
    mode: 'cli',
    nested: NO_NESTED,
  })
  return { runtime, modules, registry, prompts }
}

describe('title mechanism', () => {
  it('advertises the rename as a prompt rule, not only as a tool', () => {
    const { registry, prompts, modules } = run()
    expect(registry.get(TITLE_TOOL_NAME)).toBeDefined()
    const section = prompts.get('session-title')
    expect(section).toBeDefined()
    expect(section).toContain(TITLE_TOOL_NAME)
    expect(section).toContain('第一次回复')
    // The switch that hides the tool hides the instruction too.
    expect(modules.ownerOfTool(TITLE_TOOL_NAME)).toBe('title')
  })

  it('takes the section and the tool back on dispose', () => {
    const { runtime, registry, prompts } = run()
    runtime.dispose()
    expect(prompts.has('session-title')).toBe(false)
    expect(registry.get(TITLE_TOOL_NAME)).toBeUndefined()
  })
})

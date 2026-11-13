import { describe, expect, it } from 'vitest'
import { loadConfig } from '../../../config/index.js'
import { createComposition } from '../../composition.js'
import { DESKTOP_TOOL_NAMES } from '../desktop-tool-names.js'

describe('desktop tool registration', () => {
  it('registers every authoritative desktop tool name exactly once', () => {
    const cfg = loadConfig()
    const c = createComposition(cfg, { mode: 'desktop' })
    const names = c.registry
      .list()
      .map((t) => t.name)
      .sort()
    const expected = [...DESKTOP_TOOL_NAMES].sort()
    expect(names).toEqual(expected)
    expect(names).toHaveLength(DESKTOP_TOOL_NAMES.length)
  })

  it('keeps the foreground-budget note on the wrapped shell descriptor', () => {
    // The proxy wrapper used to replace description/usage with a hand-written
    // copy, silently dropping the 2-minute detach paragraph for every desktop
    // session — proxy set or not.
    const c = createComposition(loadConfig(), { mode: 'desktop' })
    const usage = c.registry.get('shell::exec')?.definition.usage ?? ''
    const description = c.registry.get('shell::exec')?.definition.description ?? ''
    expect(usage).toContain('前台预算')
    expect(usage).toContain('background:true')
    expect(usage).toContain('shell::set_proxy')
    expect(description).toContain('HTTP(S)_PROXY')
    expect(description).toContain('工作区默认 cwd')
  })

  it('keeps slim cli surface', () => {
    const cfg = loadConfig()
    const c = createComposition(cfg, { mode: 'cli' })
    const names = new Set(c.registry.list().map((t) => t.name))
    expect(names.has('shell::exec')).toBe(true)
    expect(names.has('fs::read_file')).toBe(true)
    expect(names.has('plugin::help')).toBe(true)
    // The mechanisms (plan/goal/memory/scheduler/subagent/workflow) are
    // program-level and are offered in both modes, so absence — not a magic
    // count — is what makes the CLI surface slim: none of the desktop families
    // below are here.
    for (const desktopOnly of ['bdy::ls', 'llm::list_models', 'ui::present', 'web::search']) {
      expect(names.has(desktopOnly), desktopOnly).toBe(false)
    }
  })
})

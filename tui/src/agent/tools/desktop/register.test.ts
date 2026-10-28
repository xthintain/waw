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

import { describe, expect, it } from 'vitest'
import { loadConfig } from '../../../config/index.js'
import { createComposition } from '../../composition.js'
import { DESKTOP_TOOL_NAMES } from '../desktop-tool-names.js'

describe('desktop tool registration', () => {
  it('registers every authoritative desktop tool name exactly once', () => {
    const cfg = loadConfig()
    // `host::restart` belongs to the HTTP host, which supplies the port. Without
    // one the tool is absent by design (a terminal has no process to replace).
    const hostRestart = { restart: async () => ({ ok: false as const, reason: 'test' }) }
    const c = createComposition(cfg, { mode: 'desktop', hostRestart })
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

  it('registers the same pack in CLI mode, minus the host surfaces', () => {
    const cfg = loadConfig()
    const cli = createComposition(cfg, { mode: 'cli' })
    const names = new Set(cli.registry.list().map((t) => t.name))
    // The shell, the fenced file ops and the discovery gates are the floor of
    // every session.
    for (const n of ['shell::exec', 'fs::read_file', 'plugin::help', 'tool::search']) {
      expect(names.has(n), n).toBe(true)
    }
    // The rest of the pack — the desktop families that used to be desktop-only —
    // is registered here too. One pack, two hosts: the difference is surfaces.
    for (const shared of [
      'bdy::ls',
      'llm::list_models',
      'web::search',
      'code::map',
      'misc::calc',
    ]) {
      expect(names.has(shared), shared).toBe(true)
    }
    // And the surfaces a terminal does not have are ABSENT, not merely refusing:
    // a registered tool that can only say "no surface" costs a turn every time.
    for (const surfaceOnly of [
      'ui::present',
      'ui::report',
      'ui::suggest',
      'cmd::task',
      'host::restart',
    ]) {
      expect(names.has(surfaceOnly), surfaceOnly).toBe(false)
    }
  })

  it('enforces the tool blacklist in CLI mode too', async () => {
    // It used to be read, shown by `/config`, and never consulted in the CLI —
    // only the desktop executor received it.
    const cfg = { ...loadConfig(), toolBlacklist: ['misc::calc'] }
    const c = createComposition(cfg, { mode: 'cli' })
    const ctx = { requestId: 't', signal: new AbortController().signal, workspaceRoot: '/tmp' }
    c.surface.advertise(['misc::calc'])
    const res = await c.executor.call('misc::calc', { a: 2, op: 'mul', b: 3 }, ctx)
    expect(res.isError).toBeFalsy()
    expect(res.content[0]?.type === 'text' ? res.content[0].text : '').toContain(
      '__waw_tool_approval_required__',
    )
    c.bundled.dispose()
  })
})

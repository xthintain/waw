/**
 * A name the model wrote, matched to a name that exists.
 *
 * The bug this pins: a session retried `cmd-plan-update-todo` 42 times and
 * stopped mid-task. Nothing was wrong with the plan, the tools, or the wire —
 * the model wrote the built-in's name with the wire's separators, the lookup
 * missed, and the refusal ("external tool not loaded — call tool::load first")
 * taught it the wrong lesson.
 */
import { describe, expect, it } from 'vitest'
import { nearToolNames, resolveToolName, unknownToolText } from './tool-name-match.js'

const NAMES = [
  'cmd::plan::update_todo',
  'cmd::plan::get',
  'cmd::goal::update',
  'shell::exec',
  'fs::read_file',
  'ui::report',
]

function lookup(name: string): string | undefined {
  return NAMES.includes(name) ? name : undefined
}

describe('resolveToolName', () => {
  it('keeps an exact name exact', () => {
    const hit = resolveToolName('shell::exec', NAMES, lookup)
    expect(hit).toMatchObject({ name: 'shell::exec', exact: true })
  })

  it('finds a built-in the model spelled with the wire separators', () => {
    // The real retry loop: `cmd::plan::update_todo` written as `cmd-plan-update-todo`.
    const hit = resolveToolName('cmd-plan-update-todo', NAMES, lookup)
    expect(hit).toMatchObject({ name: 'cmd::plan::update_todo', exact: false })
    // A third spelling from the same session, mixing both.
    expect(resolveToolName('cmd-plan-update_todo', NAMES, lookup)?.name).toBe(
      'cmd::plan::update_todo',
    )
    expect(resolveToolName('CMD.PLAN.UPDATE-TODO', NAMES, lookup)?.name).toBe(
      'cmd::plan::update_todo',
    )
  })

  it('does not guess between two tools that collapse to the same loose name', () => {
    const ambiguous = ['web::search', 'web-search']
    const hit = resolveToolName('web_search', ambiguous, (n) =>
      ambiguous.includes(n) ? n : undefined,
    )
    expect(hit).toBeUndefined()
  })

  it('returns nothing for a name that is not a tool', () => {
    expect(resolveToolName('cmd-plan-update-todo-x', NAMES, lookup)).toBeUndefined()
  })
})

describe('nearToolNames', () => {
  it('names the tool the model meant when the spelling drifted', () => {
    expect(nearToolNames('cmd-plan-update-todo', NAMES)[0]).toBe('cmd::plan::update_todo')
  })

  it('stays empty when nothing is close', () => {
    expect(nearToolNames('totally-unrelated-name', NAMES)).toEqual([])
  })

  it('never suggests an unrelated family for a near miss', () => {
    const near = nearToolNames('fs-readfile', NAMES)
    expect(near).toContain('fs::read_file')
    expect(near).not.toContain('shell::exec')
  })
})

describe('unknownToolText', () => {
  it('points at the real name instead of telling the model to load a tool', () => {
    const text = unknownToolText('cmd-plan-update-todo', NAMES)
    expect(text).toContain('cmd::plan::update_todo')
    expect(text).not.toContain('tool::load first')
  })

  it('falls back to the plain refusal when there is nothing to suggest', () => {
    expect(unknownToolText('nope', NAMES)).toBe('tool not registered: nope')
  })
})

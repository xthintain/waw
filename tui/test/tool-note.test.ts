/**
 * A tool row's `note` is the one argument worth showing: what the tool was told
 * to act on.
 *
 * The row used to render nothing but its own name, so `shell::exec ✓ done` told
 * the reader that something succeeded but never what. The note restores the
 * command (or path, or query) without dumping the whole argument object — which
 * for `fs::write_file` would include the entire file body and swamp the row.
 */
import { describe, expect, it } from 'vitest'
import { toolIntent, toolNote } from '../src/agent/tool-note.js'

describe('toolNote — the descriptive argument, not the whole payload', () => {
  it('shows the command for a shell tool', () => {
    expect(toolNote('shell::exec', { command: 'git status' })).toBe('git status')
  })

  it('shows the path for a file tool', () => {
    expect(toolNote('fs::read_file', { path: 'tui/src/app.tsx' })).toBe('tui/src/app.tsx')
    expect(toolNote('fs::write_file', { path: 'a.ts', content: 'x'.repeat(5000) })).toBe('a.ts')
  })

  it('prefers the most descriptive key when several are present', () => {
    // `command` beats a `cwd` that merely says where it ran.
    expect(toolNote('shell::exec', { cwd: '/w', command: 'ls' })).toBe('ls')
  })

  it('falls back to the first short string argument for an unknown tool', () => {
    expect(toolNote('custom::thing', { query: 'find me' })).toBe('find me')
  })

  it('collapses a multi-line command to one row', () => {
    expect(toolNote('shell::exec', { command: 'a\nb\nc' })).toBe('a b c')
  })

  it('truncates a note that would eat the row', () => {
    const long = 'x'.repeat(400)
    const note = toolNote('shell::exec', { command: long })
    expect(note!.length).toBeLessThan(long.length)
    expect(note!.endsWith('…')).toBe(true)
  })

  it('keeps the model description off the command note', () => {
    const args = { command: 'ls', description: 'list the workspace' }
    expect(toolNote('shell::exec', args)).toBe('ls')
    expect(toolIntent(args)).toBe('list the workspace')
    expect(toolNote('custom::thing', { description: 'only a sentence' })).toBeUndefined()
  })

  it('returns nothing when there is no useful argument', () => {
    expect(toolNote('misc::echo', {})).toBeUndefined()
    expect(toolNote('misc::ask_human', { question: '' })).toBeUndefined()
  })
})

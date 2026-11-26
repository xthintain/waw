import { describe, expect, it } from 'vitest'
import { shellTarget } from '../../shell-target.js'
import { buildCodemapCommand } from './code.js'

describe('buildCodemapCommand', () => {
  it('calls a quoted program with the & operator under pwsh', () => {
    // pwsh reads a quoted first token as a string expression: `'codemap' '--deps'`
    // is a ParserError. `&` is the call operator that turns it into a command.
    const line = buildCodemapCommand('codemap', ['--deps'], shellTarget('pwsh', 'win32'))
    expect(line).toBe(`& 'codemap' '--deps'`)
  })

  it('leaves the POSIX form untouched', () => {
    const line = buildCodemapCommand('codemap', ['--deps', 'src'], shellTarget('bash', 'linux'))
    expect(line).toBe(`'codemap' '--deps' 'src'`)
  })

  it('quotes in cmd terms when the fallback shell is cmd.exe', () => {
    // cmd understands neither single quotes nor a call operator, so a bare
    // `'codemap'` there is a filename with literal quotes.
    const line = buildCodemapCommand('codemap', ['--deps'], shellTarget('cmd', 'win32'))
    expect(line).toBe(`"codemap" "--deps"`)
  })

  it('keeps a path with spaces as one argument', () => {
    const line = buildCodemapCommand(
      'C:\\Program Files\\codemap.exe',
      [],
      shellTarget('pwsh', 'win32'),
    )
    expect(line).toBe(`& 'C:\\Program Files\\codemap.exe'`)
  })
})

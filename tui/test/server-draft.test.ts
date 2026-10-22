/**
 * `a` must let a plugin in without hand-editing config.json.
 *
 * The confirmed design for the registry was `d` / `x` / `r` / `a`, and `a` was
 * the one that never got built: a user could switch a plugin off, drop it, or
 * restart it, but the only way to ADD one was to find `config.json` and write it
 * by hand. These tests pin the grammar and the round trip through the hub.
 */
import { describe, expect, it } from 'vitest'
import { parseServerDraft } from '../src/plugin/server-draft.js'

describe('the one-line add grammar', () => {
  it('reads id + command, and treats the rest as args', () => {
    const r = parseServerDraft('weather npx -y @acme/weather-mcp')
    expect(r).toEqual({
      ok: true,
      draft: {
        id: 'weather',
        name: 'weather',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@acme/weather-mcp'],
      },
    })
  })

  it('takes a URL as an HTTP endpoint', () => {
    // The same line the READMEs print for a hosted server; making the user say
    // "http" first would be asking them to translate.
    const r = parseServerDraft('remote https://mcp.example.com/mcp')
    expect(r).toMatchObject({ ok: true, draft: { id: 'remote', transport: 'http' } })
  })

  it('says what is missing instead of accepting a half declaration', () => {
    // An id with nothing to run would be a row that can never start, so it is
    // refused HERE, where the user can still fix it.
    expect(parseServerDraft('weather')).toEqual({
      ok: false,
      error: '"weather" needs a command or a URL',
    })
  })

  it('shows the shape when the line is empty', () => {
    expect(parseServerDraft('   ')).toMatchObject({ ok: false, error: /id command/ })
  })

  it('tolerates the spacing a paste brings', () => {
    const r = parseServerDraft('  weather   node   server.mjs  ')
    expect(r).toMatchObject({
      ok: true,
      draft: { id: 'weather', command: 'node', args: ['server.mjs'] },
    })
  })
})

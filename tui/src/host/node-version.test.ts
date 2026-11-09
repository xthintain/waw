import { describe, expect, it } from 'vitest'
import { nodeVersionSupported, parseNodeVersion } from './node-version.js'

describe('nodeVersionSupported', () => {
  it('rejects the versions whose node:sqlite still needs a flag', () => {
    // These are the ones that used to die inside the module graph, with no
    // message the desktop could show.
    for (const version of ['20.19.0', '22.0.0', '22.12.0', '23.0.0', '23.3.9']) {
      expect(nodeVersionSupported(version).ok, version).toBe(false)
    }
  })

  it('accepts the first unflagged releases and everything after', () => {
    for (const version of ['22.13.0', '22.13.1', '23.4.0', '24.0.0', 'v25.1.2']) {
      expect(nodeVersionSupported(version).ok, version).toBe(true)
    }
  })

  it('turns an unparseable version into a message, not a crash', () => {
    const verdict = nodeVersionSupported(undefined)
    expect(verdict.ok).toBe(false)
    expect(verdict.message).toContain('Node')
  })

  it('parses the shapes Node actually reports', () => {
    expect(parseNodeVersion('22.13.4')).toEqual([22, 13, 4])
    expect(parseNodeVersion('v23.4.0-rc.1')).toEqual([23, 4, 0])
    expect(parseNodeVersion('nightly')).toBeNull()
  })
})

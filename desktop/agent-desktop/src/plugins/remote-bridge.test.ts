import { describe, expect, it } from 'vitest'

/**
 * Which local build gets uploaded for a remote target.
 *
 * A name that forgets the arch is not a cosmetic bug: it uploads a binary the
 * host cannot execute, and the failure arrives later as "cannot run this
 * program" from cmdbash. These cases pin the selection to the probed target,
 * and pin that the unversioned file is only ever offered to this desktop's own
 * target.
 */
type Bridge = {
  binaryNamesFor(
    os?: 'posix' | 'windows',
    info?: { osName?: string; arch?: string },
    local?: { osName: string; arch: string },
  ): string[]
}

const load = async (): Promise<Bridge> => (await import('./remote-bridge.mjs' as string)) as Bridge

const local = { osName: 'linux', arch: 'amd64' }

describe('remote agent binary names', () => {
  it('names both Windows arches, and only offers the legacy exe to amd64', async () => {
    const { binaryNamesFor } = await load()
    expect(binaryNamesFor('windows', { arch: 'amd64' }, local)).toEqual([
      'waw-remote-agent-windows-amd64.exe',
      'waw-remote-agent.exe',
    ])
    expect(binaryNamesFor('windows', { arch: 'arm64' }, local)).toEqual([
      'waw-remote-agent-windows-arm64.exe',
    ])
    // PROCESSOR_ARCHITECTURE spellings are normalised, not passed through.
    expect(binaryNamesFor('windows', { arch: 'ARM64' }, local)[0]).toBe(
      'waw-remote-agent-windows-arm64.exe',
    )
  })

  it('targets the POSIX OS/arch it probed, never another arch', async () => {
    const { binaryNamesFor } = await load()
    expect(binaryNamesFor('posix', { osName: 'linux', arch: 'amd64' }, local)).toEqual([
      'waw-remote-agent-linux-amd64',
      'waw-remote-agent',
    ])
    expect(binaryNamesFor('posix', { osName: 'linux', arch: 'arm64' }, local)).toEqual([
      'waw-remote-agent-linux-arm64',
    ])
    expect(binaryNamesFor('posix', { osName: 'darwin', arch: 'arm64' }, local)).toEqual([
      'waw-remote-agent-darwin-arm64',
    ])
  })

  it('falls back to this desktop target only when the probe said nothing', async () => {
    const { binaryNamesFor } = await load()
    expect(binaryNamesFor('posix', {}, local)).toEqual([
      'waw-remote-agent-linux-amd64',
      'waw-remote-agent',
    ])
    expect(binaryNamesFor('posix', { arch: 'x86_64' }, local)[0]).toBe(
      'waw-remote-agent-linux-amd64',
    )
  })
})

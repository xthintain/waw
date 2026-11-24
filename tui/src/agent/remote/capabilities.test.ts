import { afterEach, describe, expect, it } from 'vitest'
import {
  clearRemoteCapabilities,
  remoteCapabilitiesFor,
  setRemoteCapabilities,
} from './capabilities.js'

const windows = {
  os: 'windows' as const,
  defaultShell: 'pwsh',
  shells: ['pwsh', 'gitbash'],
  posixShell: 'gitbash',
  posixScripts: true,
}

describe('remote shell capabilities', () => {
  afterEach(() => clearRemoteCapabilities())

  it('keys by ssh host and ignores blank hosts', () => {
    setRemoteCapabilities(' win-host ', windows)
    setRemoteCapabilities('', windows)
    expect(remoteCapabilitiesFor('win-host')).toEqual(windows)
    expect(remoteCapabilitiesFor('')).toBeNull()
    expect(remoteCapabilitiesFor(undefined)).toBeNull()
    expect(remoteCapabilitiesFor('other')).toBeNull()
  })

  it('replaces a host entry with the freshest ping', () => {
    setRemoteCapabilities('h', windows)
    setRemoteCapabilities('h', { ...windows, shells: ['pwsh'], posixScripts: false })
    expect(remoteCapabilitiesFor('h')?.posixScripts).toBe(false)
    expect(remoteCapabilitiesFor('h')?.shells).toEqual(['pwsh'])
  })

  it('clears everything between cases', () => {
    setRemoteCapabilities('h', windows)
    clearRemoteCapabilities()
    expect(remoteCapabilitiesFor('h')).toBeNull()
  })
})

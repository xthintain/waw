import { describe, expect, it } from 'vitest'
import {
  formatRemoteLocation,
  isAbsoluteRemotePath,
  isWindowsRemotePath,
  joinRemotePath,
  normalizeRemotePath,
  parentRemotePath,
  remoteCrumbs,
  remoteDriveOf,
  remotePathFlavor,
} from './remote-path'

describe('remote path UI rules', () => {
  it('recognises absolute POSIX and Windows paths', () => {
    expect(isAbsoluteRemotePath('/data/ws')).toBe(true)
    expect(isAbsoluteRemotePath('C:/Users/q')).toBe(true)
    expect(isAbsoluteRemotePath('c:\\Users\\q')).toBe(true)
    expect(isAbsoluteRemotePath('relative')).toBe(false)
    expect(isAbsoluteRemotePath('C:')).toBe(false)
    expect(isWindowsRemotePath('C:/x')).toBe(true)
    expect(remotePathFlavor('/data/ws')).toBe('posix')
  })

  it('normalises the spelling without losing a drive root', () => {
    expect(normalizeRemotePath('c:\\Users\\q\\ws\\')).toBe('C:/Users/q/ws')
    expect(normalizeRemotePath('C:/')).toBe('C:/')
    expect(normalizeRemotePath('/data/ws//')).toBe('/data/ws')
    expect(normalizeRemotePath('')).toBe('/')
    expect(joinRemotePath('C:/', 'x')).toBe('C:/x')
    expect(joinRemotePath('/data/ws', 'x')).toBe('/data/ws/x')
  })

  it('names the drive a path sits on, and only for Windows', () => {
    expect(remoteDriveOf('d:\\workspace\\x')).toBe('D:')
    expect(remoteDriveOf('C:/')).toBe('C:')
    expect(remoteDriveOf('/data/ws')).toBe('')
    expect(remoteDriveOf('relative')).toBe('')
  })

  it('finds the parent directory on both flavors', () => {
    expect(parentRemotePath('/data/ws')).toBe('/data')
    expect(parentRemotePath('/data')).toBe('/')
    expect(parentRemotePath('/')).toBeNull()
    expect(parentRemotePath('C:/Users/q')).toBe('C:/Users')
    expect(parentRemotePath('C:/Users')).toBe('C:/')
    expect(parentRemotePath('C:/')).toBeNull()
  })

  it('builds breadcrumbs that include the root', () => {
    expect(remoteCrumbs('/data/ws')).toEqual([
      { label: '/', path: '/' },
      { label: 'data', path: '/data' },
      { label: 'ws', path: '/data/ws' },
    ])
    expect(remoteCrumbs('C:/Users/q')).toEqual([
      { label: 'C:', path: 'C:/' },
      { label: 'Users', path: 'C:/Users' },
      { label: 'q', path: 'C:/Users/q' },
    ])
    expect(remoteCrumbs('C:/')).toEqual([{ label: 'C:', path: 'C:/' }])
  })

  it('formats a project location for both flavors', () => {
    expect(formatRemoteLocation('oem', '/data/ws')).toBe('ssh://oem/data/ws')
    expect(formatRemoteLocation('win', 'C:/Users/q/ws')).toBe('ssh://win/C:/Users/q/ws')
    expect(formatRemoteLocation('win', 'C:\\Users\\q\\ws\\')).toBe('ssh://win/C:/Users/q/ws')
    expect(formatRemoteLocation('win', 'C:/')).toBe('ssh://win/C:/')
    expect(formatRemoteLocation('', '/data/ws')).toBeNull()
    expect(formatRemoteLocation('oem', 'relative')).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import {
  browseRoot,
  isAbsoluteRemoteRoot,
  isWindowsRoot,
  joinRemotePath,
  normalizeRemoteRoot,
  remoteFlavorOf,
  remotePathInside,
  sameRemotePath,
  toForwardSlashes,
} from './flavor.js'
import { isRemoteRoot, resolveRemotePath } from './paths.js'

/**
 * The vectors here are shared with the SSH bridge's copy of these rules
 * (`desktop/agent-desktop/src/plugins/remote-os.test.ts`): the two files cannot
 * import each other, so the same expectations have to hold on both sides.
 */
describe('remote flavor', () => {
  it('recognises a Windows drive root, bare and with backslashes', () => {
    expect(isWindowsRoot('C:/Users/qthin')).toBe(true)
    expect(isWindowsRoot('c:\\Users\\qthin')).toBe(true)
    expect(isWindowsRoot('/data/ws')).toBe(false)
    expect(isWindowsRoot('C:')).toBe(false)
    expect(isWindowsRoot('C:relative')).toBe(false)
    expect(remoteFlavorOf('C:/ws')).toBe('windows')
    expect(remoteFlavorOf('/data/ws')).toBe('posix')
  })

  it('accepts both absolute forms and nothing else', () => {
    expect(isAbsoluteRemoteRoot('/data/ws')).toBe(true)
    expect(isAbsoluteRemoteRoot('C:/ws')).toBe(true)
    expect(isAbsoluteRemoteRoot('c:\\ws')).toBe(true)
    expect(isAbsoluteRemoteRoot('relative')).toBe(false)
    expect(isAbsoluteRemoteRoot('C:')).toBe(false)
    expect(isAbsoluteRemoteRoot('')).toBe(false)
  })

  it('normalises to forward slashes without losing the drive-root slash', () => {
    expect(normalizeRemoteRoot('C:\\Users\\qthin\\ws\\')).toBe('C:/Users/qthin/ws')
    expect(normalizeRemoteRoot('c:/Users//qthin/')).toBe('C:/Users/qthin')
    expect(normalizeRemoteRoot('c:\\')).toBe('C:/')
    expect(normalizeRemoteRoot('/data/ws//')).toBe('/data/ws')
    expect(normalizeRemoteRoot('/')).toBe('/')
    expect(normalizeRemoteRoot('')).toBe('/')
    expect(toForwardSlashes('a\\b')).toBe('a/b')
  })

  it('compares containment without case on Windows and with case on POSIX', () => {
    expect(remotePathInside('C:/ws', 'c:/WS/sub', 'windows')).toBe(true)
    expect(remotePathInside('C:/ws', 'C:/ws2', 'windows')).toBe(false)
    expect(remotePathInside('C:/', 'C:/any', 'windows')).toBe(true)
    expect(remotePathInside('/data/ws', '/data/WS/sub')).toBe(false)
    expect(sameRemotePath('C:/WS', 'c:/ws/')).toBe(true)
    expect(sameRemotePath('/data/ws', '/data/WS/')).toBe(false)
  })

  it('joins a child onto a drive root and a normal root', () => {
    expect(joinRemotePath('C:/', 'x')).toBe('C:/x')
    expect(joinRemotePath('C:/ws', '/x')).toBe('C:/ws/x')
    expect(joinRemotePath('/', 'x')).toBe('/x')
    expect(joinRemotePath('/data/ws', 'x')).toBe('/data/ws/x')
  })

  it('starts browsing at the drive root on Windows', () => {
    expect(browseRoot('windows')).toBe('C:/')
    expect(browseRoot('posix')).toBe('/')
  })
})

describe('resolveRemotePath — Windows root', () => {
  const roots = ['C:/Users/qthin/ws']

  it('resolves relative paths, backslashes included', () => {
    expect(resolveRemotePath(roots, 'src/app.ts')).toEqual({
      ok: true,
      path: 'C:/Users/qthin/ws/src/app.ts',
    })
    expect(resolveRemotePath(roots, 'src\\app.ts')).toEqual({
      ok: true,
      path: 'C:/Users/qthin/ws/src/app.ts',
    })
    expect(resolveRemotePath(roots, '.')).toEqual({ ok: true, path: 'C:/Users/qthin/ws' })
    expect(resolveRemotePath(roots, 'sub\\..\\file.txt')).toEqual({
      ok: true,
      path: 'C:/Users/qthin/ws/file.txt',
    })
  })

  it('keeps an absolute path on the same drive and rejects escapes', () => {
    expect(resolveRemotePath(roots, 'C:/Users/qthin/ws/a/../b')).toEqual({
      ok: true,
      path: 'C:/Users/qthin/ws/b',
    })
    expect(resolveRemotePath(roots, 'C:/Windows/system32').ok).toBe(false)
    expect(resolveRemotePath(roots, 'D:/ws').ok).toBe(false)
    expect(resolveRemotePath(roots, '../../../../etc').ok).toBe(false)
  })

  it('treats the root case-insensitively', () => {
    expect(resolveRemotePath(['C:/WS'], 'c:/ws/sub')).toEqual({ ok: true, path: 'C:/ws/sub' })
    expect(isRemoteRoot(['C:/WS'], 'c:/ws/')).toBe(true)
    expect(isRemoteRoot(['C:/WS'], 'C:/ws/sub')).toBe(false)
  })
})

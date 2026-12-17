import { describe, expect, it } from 'vitest'
import { isRemoteRoot, remoteRoots, resolveRemotePath, shQuote } from './paths.js'

describe('resolveRemotePath', () => {
  const roots = remoteRoots('/data/ws')

  it('keeps relative paths inside the binding', () => {
    expect(resolveRemotePath(roots, 'src/app.ts')).toEqual({
      ok: true,
      path: '/data/ws/src/app.ts',
    })
    expect(resolveRemotePath(roots, './src/../src/app.ts')).toEqual({
      ok: true,
      path: '/data/ws/src/app.ts',
    })
    expect(resolveRemotePath(roots, '.')).toEqual({ ok: true, path: '/data/ws' })
  })

  it('accepts an absolute path inside the binding', () => {
    expect(resolveRemotePath(roots, '/data/ws/sub')).toEqual({ ok: true, path: '/data/ws/sub' })
  })

  it('refuses escapes, which exec would otherwise happily perform', () => {
    const escaped = resolveRemotePath(roots, '../etc/passwd')
    expect(escaped.ok).toBe(false)
    const outside = resolveRemotePath(roots, '/etc/passwd')
    expect(outside.ok).toBe(false)
  })

  it('refuses a sibling directory that only shares the prefix', () => {
    expect(resolveRemotePath(roots, '/data/ws-other/file').ok).toBe(false)
  })
})

describe('resolveRemotePath — Windows', () => {
  const roots = remoteRoots('C:/Users/alice/ws')

  it('resolves ordinary relative and absolute paths inside the binding', () => {
    expect(resolveRemotePath(roots, 'src/app.ts')).toEqual({
      ok: true,
      path: 'C:/Users/alice/ws/src/app.ts',
    })
    expect(resolveRemotePath(roots, 'C:/Users/alice/ws/sub')).toEqual({
      ok: true,
      path: 'C:/Users/alice/ws/sub',
    })
  })

  it('refuses Win32 alias segments, reserved devices, ADS colons and drive-relative paths', () => {
    for (const bad of [
      '.. /.. /Users/Public',
      '.. .',
      'sub/.. /escape',
      'foo.',
      'foo ',
      'NUL',
      'nested/CON.txt',
      'a:b',
      'C:relative',
      'C:/Users/alice/ws-evil/x',
    ]) {
      expect(resolveRemotePath(roots, bad).ok, bad).toBe(false)
    }
  })
})

describe('isRemoteRoot', () => {
  it('recognises the binding itself, with or without a trailing slash', () => {
    expect(isRemoteRoot(['/data/ws'], '/data/ws')).toBe(true)
    expect(isRemoteRoot(['/data/ws/'], '/data/ws')).toBe(true)
    expect(isRemoteRoot(['/data/ws'], '/data/ws/sub')).toBe(false)
  })
})

describe('shQuote', () => {
  it('quotes spaces and embedded single quotes for the remote shell', () => {
    expect(shQuote('/data/ws/a b.txt')).toBe(`'/data/ws/a b.txt'`)
    expect(shQuote(`/data/it's`)).toBe(`'/data/it'\\''s'`)
  })
})

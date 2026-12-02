import { describe, expect, it } from 'vitest'
import { isSafeBrowserUrl, normalizeBrowserInput } from './browser-url'

describe('normalizeBrowserInput', () => {
  it('opens a bare host over https', () => {
    expect(normalizeBrowserInput('example.com')).toEqual({
      url: 'https://example.com/',
      kind: 'url',
    })
  })

  it('treats localhost as a plain-http dev server', () => {
    expect(normalizeBrowserInput('localhost:5190')?.url).toBe('http://localhost:5190/')
    expect(normalizeBrowserInput('127.0.0.1:8080/x')?.url).toBe('http://127.0.0.1:8080/x')
  })

  it('keeps an explicit http(s) URL', () => {
    expect(normalizeBrowserInput('https://example.com/a?b=1')).toEqual({
      url: 'https://example.com/a?b=1',
      kind: 'url',
    })
  })

  it('turns a phrase into a search', () => {
    const target = normalizeBrowserInput('claude code')
    expect(target?.kind).toBe('search')
    expect(target?.url).toBe('https://www.bing.com/search?q=claude%20code')
  })

  it('refuses dangerous or local schemes instead of searching them', () => {
    expect(normalizeBrowserInput('javascript:alert(1)')).toBeNull()
    expect(normalizeBrowserInput('file:///C:/Windows')).toBeNull()
    expect(normalizeBrowserInput('data:text/html,<h1>x</h1>')).toBeNull()
    expect(normalizeBrowserInput('  ')).toBeNull()
  })

  it('allows the blank page explicitly', () => {
    expect(normalizeBrowserInput('about:blank')).toEqual({ url: 'about:blank', kind: 'url' })
  })

  it('refuses the shell’s own reserved origins', () => {
    expect(normalizeBrowserInput('http://ipc.localhost/')).toBeNull()
    expect(normalizeBrowserInput('https://tauri.localhost/x')).toBeNull()
    expect(normalizeBrowserInput('asset.localhost/foo')).toBeNull()
  })
})

describe('isSafeBrowserUrl', () => {
  it('accepts http, https and about:blank only', () => {
    expect(isSafeBrowserUrl('https://example.com/')).toBe(true)
    expect(isSafeBrowserUrl('http://localhost:3000/')).toBe(true)
    expect(isSafeBrowserUrl('about:blank')).toBe(true)
    expect(isSafeBrowserUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeBrowserUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeBrowserUrl('not a url')).toBe(false)
    expect(isSafeBrowserUrl('http://ipc.localhost/')).toBe(false)
    expect(isSafeBrowserUrl('http://tauri.localhost/')).toBe(false)
    expect(isSafeBrowserUrl('http://asset.localhost/')).toBe(false)
  })
})

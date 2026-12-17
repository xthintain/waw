import { afterEach, describe, expect, it } from 'vitest'
import { ToolRegistry } from '../../tool-registry.js'
import type { CallToolResult, ToolContext } from '../../types.js'
import {
  allowPrivateFetchFromEnv,
  isPrivateHost,
  parseLooseIpv4,
  validateFetchUrl,
} from './web-url.js'
import { registerDesktopWebTools } from './web.js'

const ctx: ToolContext = {
  requestId: 'web-url-test',
  signal: new AbortController().signal,
  workspaceRoot: process.cwd(),
}

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

const originalAllow = process.env.WAW_ALLOW_PRIVATE_FETCH

afterEach(() => {
  if (originalAllow === undefined) delete process.env.WAW_ALLOW_PRIVATE_FETCH
  else process.env.WAW_ALLOW_PRIVATE_FETCH = originalAllow
})

describe('validateFetchUrl', () => {
  it('accepts public http and https URLs after trimming', () => {
    expect(validateFetchUrl('https://example.com/a?b=c')).toEqual({
      ok: true,
      url: 'https://example.com/a?b=c',
    })
    expect(validateFetchUrl('  http://example.com  ')).toEqual({
      ok: true,
      url: 'http://example.com',
    })
  })

  it('rejects empty, dash-prefixed and malformed URLs', () => {
    expect(validateFetchUrl('   ')).toEqual({ ok: false, error: 'url is required' })
    expect(validateFetchUrl('-o/tmp/x')).toEqual({
      ok: false,
      error: "fetch rejected: URL must not start with '-'",
    })
    expect(validateFetchUrl('--config /tmp/cfg')).toEqual({
      ok: false,
      error: "fetch rejected: URL must not start with '-'",
    })
    expect(validateFetchUrl('not a url')).toEqual({
      ok: false,
      error: 'fetch rejected: invalid URL',
    })
    expect(validateFetchUrl('http://example.com/\nfoo')).toEqual({
      ok: false,
      error: 'fetch rejected: invalid URL',
    })
  })

  it('allows only http and https schemes', () => {
    for (const url of [
      'file:///etc/passwd',
      'ftp://example.com/a',
      'gopher://example.com/',
      'data:text/plain,hi',
    ]) {
      expect(validateFetchUrl(url), url).toEqual({
        ok: false,
        error: 'fetch rejected: only http and https URLs are allowed',
      })
    }
  })

  it.each([
    'http://localhost/',
    'http://localhost:8080/',
    'http://foo.localhost/',
    'http://127.0.0.1/',
    'http://127.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0177.0.0.1/',
    'http://0x7f.1/',
    'http://0.0.0.0/',
    'http://10.0.0.1/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/',
    'http://[::1]/',
    'http://[::]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:192.168.0.1]/',
    'http://metadata.google.internal/',
    'http://printer.local/',
    'http://api.internal/',
  ])('rejects loopback/private/metadata host %s', (url) => {
    expect(validateFetchUrl(url), url).toEqual({
      ok: false,
      error: 'fetch rejected: private or loopback host is not allowed',
    })
  })

  it('allows public addresses including mapped public IPv6', () => {
    for (const url of [
      'http://8.8.8.8/',
      'http://172.32.0.1/',
      'http://172.15.0.1/',
      'http://[2606:4700:4700::1111]/',
      'http://[::ffff:8.8.8.8]/',
    ]) {
      expect(validateFetchUrl(url), url).toMatchObject({ ok: true })
    }
  })

  it('allows private hosts only when explicitly enabled (tests)', () => {
    expect(validateFetchUrl('http://127.0.0.1:8888/', true)).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8888/',
    })
    expect(validateFetchUrl('http://localhost/', true)).toMatchObject({ ok: true })
    expect(validateFetchUrl('file:///etc/passwd', true)).toMatchObject({ ok: false })
    expect(validateFetchUrl('-o/tmp/x', true)).toMatchObject({ ok: false })
  })

  it('reads the test-only allow-private environment switch', () => {
    delete process.env.WAW_ALLOW_PRIVATE_FETCH
    expect(allowPrivateFetchFromEnv()).toBe(false)
    process.env.WAW_ALLOW_PRIVATE_FETCH = '0'
    expect(allowPrivateFetchFromEnv()).toBe(false)
    process.env.WAW_ALLOW_PRIVATE_FETCH = '1'
    expect(allowPrivateFetchFromEnv()).toBe(true)
  })

  it('parses loose IPv4 shorthand and detects private hosts', () => {
    expect(parseLooseIpv4('2130706433')).toEqual([127, 0, 0, 1])
    expect(parseLooseIpv4('0x7f.1')).toEqual([127, 0, 0, 1])
    expect(parseLooseIpv4('0177.0.0.1')).toEqual([127, 0, 0, 1])
    expect(parseLooseIpv4('example.com')).toBeNull()
    expect(isPrivateHost('127.0.0.1')).toBe(true)
    expect(isPrivateHost('example.com')).toBe(false)
    expect(isPrivateHost('[::1]')).toBe(true)
  })
})

describe('web::fetch validation gate', () => {
  it('rejects private and file URLs before invoking curl', async () => {
    const registry = new ToolRegistry()
    registerDesktopWebTools(registry, process.cwd())
    const handler = registry.get('web::fetch')!.handler
    const loopback = await handler({ url: 'http://127.0.0.1:8888/' }, ctx)
    expect(loopback.isError).toBe(true)
    expect(text(loopback)).toContain('private or loopback host')
    const file = await handler({ url: 'file:///etc/passwd' }, ctx)
    expect(file.isError).toBe(true)
    expect(text(file)).toContain('only http and https')
    const opt = await handler({ url: '-o/tmp/pwn' }, ctx)
    expect(opt.isError).toBe(true)
    expect(text(opt)).toContain("must not start with '-'")
  })
})

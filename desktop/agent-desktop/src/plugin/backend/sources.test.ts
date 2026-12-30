import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createAuthenticatedModuleLoader,
  fetchHostModule,
  fetchHostPluginNames,
  resolvePluginSource,
} from './sources'
import { getPluginLogs, resetPluginLogsForTest } from '../plugin-log-store'

type Call = { url: string; init?: RequestInit }

function response(
  body: string,
  opts: { status?: number; contentType?: string; url?: string } = {},
): Response {
  const status = opts.status ?? 200
  const headers = new Headers()
  if (opts.contentType) headers.set('content-type', opts.contentType)
  const res = new Response(body, { status, headers })
  if (opts.url) Object.defineProperty(res, 'url', { value: opts.url })
  return res
}

describe('host plugin source authentication (SEC-031)', () => {
  beforeEach(() => {
    resetPluginLogsForTest()
  })

  afterEach(() => {
    resetPluginLogsForTest()
    vi.unstubAllGlobals()
  })

  it('sends the host token and rejects unauthenticated plugin listings', async () => {
    const calls: Call[] = []
    const ok = await fetchHostPluginNames('http://127.0.0.1:5191', 'secret', async (url, init) => {
      calls.push({ url, init })
      return response(
        JSON.stringify({ contract: 'waw-plugin/1', files: [{ name: 'remote-agent.plugin.mjs' }] }),
        {
          contentType: 'application/json; charset=utf-8',
          url: 'http://127.0.0.1:5191/plugin-files',
        },
      )
    })
    expect(ok).toEqual(['remote-agent.plugin.mjs'])
    expect(new Headers(calls[0]?.init?.headers).get('X-WAW-Token')).toBe('secret')
    expect(calls[0]?.init?.redirect).toBe('error')

    const denied = await fetchHostPluginNames('http://127.0.0.1:5191', 'secret', async () =>
      response(JSON.stringify({ ok: false }), {
        status: 403,
        contentType: 'application/json',
        url: 'http://127.0.0.1:5191/plugin-files',
      }),
    )
    expect(denied).toBeNull()
  })

  it('refuses a fake listener that answers plugin-list with non-JSON or foreign origin', async () => {
    const nonJson = await fetchHostPluginNames('http://127.0.0.1:5191', 'secret', async () =>
      response('not json', {
        contentType: 'text/html',
        url: 'http://127.0.0.1:5191/plugin-files',
      }),
    )
    expect(nonJson).toBeNull()

    const foreign = await fetchHostPluginNames('http://127.0.0.1:5191', 'secret', async () =>
      response(JSON.stringify({ contract: 'waw-plugin/1', files: [{ name: 'x.plugin.mjs' }] }), {
        contentType: 'application/json',
        url: 'http://127.0.0.1:9999/plugin-files',
      }),
    )
    expect(foreign).toBeNull()
  })

  it('rejects unauthenticated or wrongly typed module downloads', async () => {
    await expect(
      fetchHostModule('http://127.0.0.1:5191', 'x.plugin.mjs', 'secret', 1, async () =>
        response('denied', {
          status: 401,
          contentType: 'text/plain',
          url: 'http://127.0.0.1:5191/plugin-modules/x.plugin.mjs',
        }),
      ),
    ).rejects.toThrow(/HTTP 401/)

    await expect(
      fetchHostModule('http://127.0.0.1:5191', 'x.plugin.mjs', 'secret', 1, async () =>
        response('<html></html>', {
          contentType: 'text/html',
          url: 'http://127.0.0.1:5191/plugin-modules/x.plugin.mjs',
        }),
      ),
    ).rejects.toThrow(/unexpected content type/)
  })

  it('loads modules with the token through validated Blob URLs and rewrites siblings', async () => {
    const calls: Call[] = []
    const blobs = new Map<string, string>()
    let blobCount = 0
    const imported: string[] = []
    const files: Record<string, string> = {
      'demo.plugin.mjs':
        "import { helper } from './helper.mjs'\nexport default function factory() { return helper }\n",
      'helper.mjs': 'export const helper = 1\n',
    }
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
      const text = files[name]
      if (!text) return response('missing', { status: 404, contentType: 'text/plain' })
      return response(text, {
        contentType: 'text/javascript; charset=utf-8',
        url,
      })
    }
    const loader = createAuthenticatedModuleLoader('http://127.0.0.1:5191', 'secret', {
      stamp: 7,
      fetchImpl,
      createObjectURL: (blob) => {
        const url = `blob:test-${++blobCount}`
        blobs.set(url, blob.type)
        return url
      },
      importModule: async (url) => {
        imported.push(url)
        return { default: () => undefined }
      },
    })

    const mod = await loader('demo')
    expect(mod.default).toBeTypeOf('function')
    expect(imported).toEqual(['blob:test-2'])
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(new Headers(call.init?.headers).get('X-WAW-Token')).toBe('secret')
      expect(call.url).not.toContain('token=')
    }
    expect([...blobs.values()]).toEqual(['text/javascript', 'text/javascript'])
  })

  it('records fetch/resolve/import logs without leaking the host token', async () => {
    const ok = await fetchHostPluginNames('http://127.0.0.1:5191', 'secret', async () =>
      response(
        JSON.stringify({ contract: 'waw-plugin/1', files: [{ name: 'remote-agent.plugin.mjs' }] }),
        {
          contentType: 'application/json; charset=utf-8',
          url: 'http://127.0.0.1:5191/plugin-files',
        },
      ),
    )
    expect(ok).toEqual(['remote-agent.plugin.mjs'])
    const okLog = getPluginLogs().find((e) => e.stage === 'fetch' && e.level === 'info')
    expect(okLog).toBeDefined()
    expect(okLog?.detail).toContain('remote-agent.plugin.mjs')
    expect(okLog?.detail).not.toContain('secret')
    expect(okLog?.durationMs).toBeTypeOf('number')

    resetPluginLogsForTest()

    await fetchHostPluginNames('http://127.0.0.1:5191', 'secret', async () =>
      response(JSON.stringify({ ok: false }), {
        status: 403,
        contentType: 'application/json',
        url: 'http://127.0.0.1:5191/plugin-files',
      }),
    )
    await fetchHostPluginNames('http://127.0.0.1:5191', 'secret', async () =>
      response('not json', {
        contentType: 'text/html',
        url: 'http://127.0.0.1:5191/plugin-files',
      }),
    )
    await fetchHostPluginNames('http://127.0.0.1:5191', 'secret', async () =>
      response(JSON.stringify({ contract: 'waw-plugin/1', files: [{ name: 'x.plugin.mjs' }] }), {
        contentType: 'application/json',
        url: 'http://127.0.0.1:9999/plugin-files',
      }),
    )
    await fetchHostPluginNames('http://127.0.0.1:5191', 'secret', async () =>
      response(JSON.stringify({ contract: 'waw-plugin/99', files: [] }), {
        contentType: 'application/json',
        url: 'http://127.0.0.1:5191/plugin-files',
      }),
    )
    const errorLogs = getPluginLogs().filter((e) => e.level === 'error')
    expect(errorLogs.length).toBeGreaterThanOrEqual(4)
    expect(errorLogs.some((e) => e.stage === 'resolve' && e.message.includes('协议'))).toBe(true)
    for (const entry of getPluginLogs()) {
      expect(entry.message).not.toContain('secret')
      expect(entry.detail ?? '').not.toContain('secret')
    }
  })

  it('records fetch, resolve, and import metrics for authenticated module loading', async () => {
    const files: Record<string, string> = {
      'demo.plugin.mjs':
        "import { helper } from './helper.mjs'\nexport default function factory() { return helper }\n",
      'helper.mjs': 'export const helper = 1\n',
    }
    let blobCount = 0
    const loader = createAuthenticatedModuleLoader('http://127.0.0.1:5191', 'secret', {
      stamp: 9,
      fetchImpl: async (url) => {
        const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
        const text = files[name]
        return response(text ?? 'missing', {
          status: text ? 200 : 404,
          contentType: 'text/javascript; charset=utf-8',
          url,
        })
      },
      createObjectURL: () => `blob:log-${++blobCount}`,
      importModule: async () => ({ default: () => undefined }),
    })

    await loader('demo')
    const logs = getPluginLogs()
    const fetchLog = logs.find((e) => e.stage === 'fetch' && e.level === 'debug')
    const resolveLog = logs.find((e) => e.stage === 'resolve' && e.level === 'debug')
    const importLog = logs.find((e) => e.stage === 'import' && e.level === 'debug')
    expect(fetchLog?.detail).toContain('"bytes":')
    expect(fetchLog?.durationMs).toBeTypeOf('number')
    expect(resolveLog?.detail).toContain('helper.mjs')
    expect(importLog?.durationMs).toBeTypeOf('number')
    for (const entry of logs) {
      expect(entry.message).not.toContain('secret')
      expect(entry.detail ?? '').not.toContain('secret')
    }
  })

  it('warns at discover stage when resolvePluginSource falls back to EMPTY_SOURCE', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('host unreachable')
    })
    const source = await resolvePluginSource()
    expect(source.list()).toEqual([])
    const warnLog = getPluginLogs().find((e) => e.stage === 'discover' && e.level === 'warn')
    expect(warnLog).toBeDefined()
    expect(warnLog?.message).toContain('EMPTY_SOURCE')
  })
})

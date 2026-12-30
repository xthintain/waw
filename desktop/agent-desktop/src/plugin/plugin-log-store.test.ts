import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_LOG_CAPACITY,
  PLUGIN_LOG_DETAIL_MAX,
  PLUGIN_LOG_LEVELS,
  PLUGIN_LOG_MESSAGE_MAX,
  PLUGIN_LOG_SIDES,
  PLUGIN_LOG_STAGES,
  clearPluginUiLogs,
  getPluginLogs,
  logPlugin,
  resetPluginLogsForTest,
  sanitizePluginLogText,
  setPluginLogReporter,
  subscribePluginLogs,
} from './plugin-log-store'
import {
  filterPluginLogs,
  formatPluginLogTime,
  formatPluginLogsJsonl,
  formatPluginLogsText,
  mergePluginLogs,
} from '../lib/plugin-logs'
import * as transport from '../agent/tui-host-transport'
import {
  tuiClearPluginLogs,
  tuiFetchPluginLogs,
  tuiPostPluginLog,
} from '../agent/tui-host-api/plugins'

const originalFetch = globalThis.fetch

let debugSpy: ReturnType<typeof vi.spyOn>
let infoSpy: ReturnType<typeof vi.spyOn>
let warnSpy: ReturnType<typeof vi.spyOn>
let errorSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  resetPluginLogsForTest()
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('plugin-log-store', () => {
  it('exposes canonical contract constants', () => {
    expect(PLUGIN_LOG_SIDES).toEqual(['host', 'ui'])
    expect(PLUGIN_LOG_LEVELS).toEqual(['debug', 'info', 'warn', 'error'])
    expect(PLUGIN_LOG_STAGES).toEqual([
      'discover',
      'fetch',
      'resolve',
      'import',
      'eval',
      'mount',
      'extras',
      'control',
      'runtime',
      'unload',
    ])
  })

  it('maintains stable snapshot references and notifies subscribers on mutations', () => {
    const listener = vi.fn()
    const unsubscribe = subscribePluginLogs(listener)

    const initial = getPluginLogs()
    expect(getPluginLogs()).toBe(initial)
    expect(initial).toEqual([])

    const entry = logPlugin({
      level: 'info',
      stage: 'discover',
      plugin: 'wallpaper',
      message: 'discovered',
    })
    const afterAdd = getPluginLogs()
    expect(afterAdd).not.toBe(initial)
    expect(getPluginLogs()).toBe(afterAdd)
    expect(afterAdd).toEqual([entry])
    expect(listener).toHaveBeenCalledTimes(1)

    clearPluginUiLogs()
    const afterClear = getPluginLogs()
    expect(afterClear).not.toBe(afterAdd)
    expect(afterClear).toEqual([])
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
    logPlugin({ level: 'debug', stage: 'runtime', message: 'after unsub' })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('evicts oldest entries beyond PLUGIN_LOG_CAPACITY (500)', () => {
    for (let i = 0; i < PLUGIN_LOG_CAPACITY + 25; i++) {
      logPlugin({ level: 'info', stage: 'runtime', message: `msg-${i}`, ts: 1000 + i })
    }
    const logs = getPluginLogs()
    expect(logs).toHaveLength(PLUGIN_LOG_CAPACITY)
    expect(logs[0].message).toBe('msg-25')
    expect(logs[logs.length - 1].message).toBe(`msg-${PLUGIN_LOG_CAPACITY + 24}`)
  })

  it('mirrors entries to matching console methods', () => {
    logPlugin({ level: 'debug', stage: 'resolve', message: 'd' })
    logPlugin({ level: 'info', stage: 'fetch', plugin: 'wallpaper', message: 'i' })
    logPlugin({ level: 'warn', stage: 'extras', message: 'w', detail: 'why' })
    logPlugin({ level: 'error', stage: 'import', message: 'e' })

    expect(debugSpy).toHaveBeenCalledWith('[plugin:resolve] d')
    expect(infoSpy).toHaveBeenCalledWith('[plugin:fetch] [wallpaper] i')
    expect(warnSpy).toHaveBeenCalledWith('[plugin:extras] w', 'why')
    expect(errorSpy).toHaveBeenCalledWith('[plugin:import] e')
  })

  it('redacts tokens, bearer headers, api keys, and base64 data URLs and truncates long fields', () => {
    const dataUrl = `data:image/png;base64,${'A'.repeat(200)}`
    const raw = [
      'X-WAW-Token: secret-waw-token',
      'Authorization: Bearer super-secret-jwt',
      'Bearer another-token',
      'http://127.0.0.1:5191/events?token=query-secret&apiKey=key-secret',
      'api_key=alt-secret',
      'sk-1234567890abcdef',
      `hasToken: true`,
      dataUrl,
    ].join(' | ')

    const clean = sanitizePluginLogText(raw)
    expect(clean).not.toContain('secret-waw-token')
    expect(clean).not.toContain('super-secret-jwt')
    expect(clean).not.toContain('another-token')
    expect(clean).not.toContain('query-secret')
    expect(clean).not.toContain('key-secret')
    expect(clean).not.toContain('alt-secret')
    expect(clean).not.toContain('sk-1234567890abcdef')
    expect(clean).not.toContain('AAAA')
    expect(clean).toContain('X-WAW-Token=[REDACTED]')
    expect(clean).toContain('Authorization=[REDACTED]')
    expect(clean).toContain('Bearer [REDACTED]')
    expect(clean).toContain('?token=[REDACTED]')
    expect(clean).toContain('&apiKey=[REDACTED]')
    expect(clean).toContain('api_key=[REDACTED]')
    expect(clean).toContain('sk-[REDACTED]')
    expect(clean).toContain('hasToken: true')
    expect(clean).toContain(`[redacted-data-url; len=${dataUrl.length}]`)
    expect(sanitizePluginLogText(clean)).toBe(clean)

    const longEntry = logPlugin({
      level: 'error',
      stage: 'eval',
      message: 'm'.repeat(PLUGIN_LOG_MESSAGE_MAX + 50),
      detail: 'd'.repeat(PLUGIN_LOG_DETAIL_MAX + 100),
      durationMs: 12.6,
    })
    expect(longEntry.message.length).toBeLessThanOrEqual(PLUGIN_LOG_MESSAGE_MAX)
    expect(longEntry.message.endsWith('…[truncated]')).toBe(true)
    expect(longEntry.detail!.length).toBeLessThanOrEqual(PLUGIN_LOG_DETAIL_MAX)
    expect(longEntry.detail!.endsWith('…[truncated]')).toBe(true)
    expect(longEntry.durationMs).toBe(13)
  })

  it('flushes pendingReport on setPluginLogReporter (capped at 200) and swallows reporter errors', async () => {
    for (let i = 0; i < 210; i++) {
      logPlugin({ level: 'info', stage: 'discover', message: `early-${i}` })
    }

    const received: string[] = []
    setPluginLogReporter((entry) => {
      received.push(entry.message)
      if (received.length === 1) throw new Error('sync boom')
      return Promise.reject(new Error('async boom'))
    })

    expect(received).toHaveLength(200)
    expect(received[0]).toBe('early-10')
    expect(received[199]).toBe('early-209')

    await Promise.resolve()
    // Should not recursively append new logs when reporter fails
    expect(getPluginLogs()).toHaveLength(210)
  })
})

describe('lib/plugin-logs', () => {
  it('merges host and ui logs with id dedup and stable ts/id ordering', () => {
    const merged = mergePluginLogs(
      [
        { id: 'b', ts: 20, side: 'host', level: 'info', stage: 'mount', message: 'host-b' },
        {
          id: 'dup',
          ts: 10,
          side: 'host',
          level: 'warn',
          stage: 'fetch',
          message: 'dup-full',
          detail: 'full detail',
        },
      ],
      [
        { id: 'a', ts: 20, side: 'ui', level: 'error', stage: 'import', message: 'ui-a' },
        { id: 'dup', ts: 10, side: 'ui', level: 'warn', stage: 'fetch', message: 'dup-short' },
      ],
    )
    expect(merged.map((e) => e.id)).toEqual(['dup', 'a', 'b'])
    expect(merged[0].detail).toBe('full detail')
  })

  it('filters by side, level, and case-insensitive query', () => {
    const logs = [
      {
        id: '1',
        ts: 1,
        side: 'host' as const,
        level: 'info' as const,
        stage: 'discover' as const,
        plugin: 'wallpaper',
        message: 'loaded from disk',
      },
      {
        id: '2',
        ts: 2,
        side: 'ui' as const,
        level: 'error' as const,
        stage: 'fetch' as const,
        plugin: 'remote-agent',
        message: 'HTTP 401',
        detail: 'missing Token header',
      },
    ]
    expect(filterPluginLogs(logs, { side: 'host' })).toHaveLength(1)
    expect(filterPluginLogs(logs, { side: 'all', level: 'error' })).toHaveLength(1)
    expect(filterPluginLogs(logs, { query: 'WALLPAPER' })).toHaveLength(1)
    expect(filterPluginLogs(logs, { query: 'missing token' })).toHaveLength(1)
    expect(filterPluginLogs(logs, { query: 'fetch' })).toHaveLength(1)
  })

  it('formats timestamps, readable text, and JSONL', () => {
    expect(formatPluginLogTime(Number.NaN)).toBe('--:--:--.---')
    const ts = new Date(2026, 0, 2, 3, 4, 5, 67).getTime()
    expect(formatPluginLogTime(ts)).toBe('03:04:05.067')

    const entries = [
      {
        id: '1',
        ts,
        side: 'ui' as const,
        level: 'warn' as const,
        stage: 'resolve' as const,
        plugin: 'wallpaper',
        message: 'fallback empty',
        detail: 'line1\nline2',
        durationMs: 42,
      },
    ]
    const text = formatPluginLogsText(entries)
    expect(text).toBe(
      '03:04:05.067 [ui] [warn] [resolve] [wallpaper] fallback empty (42ms)\n  line1\n  line2',
    )
    const jsonl = formatPluginLogsJsonl(entries)
    expect(JSON.parse(jsonl)).toEqual(entries[0])
  })
})

describe('tui-host-api plugin logs client', () => {
  it('fetches logs with query params and handles HTTP/network errors', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          logs: [{ id: '1', ts: 1, side: 'host', level: 'info', stage: 'mount', message: 'ok' }],
        }),
        { status: 200 },
      ),
    )
    globalThis.fetch = fetchMock as typeof fetch

    const res = await tuiFetchPluginLogs({ side: 'host', level: 'info', plugin: 'wall', limit: 50 })
    expect(res.ok).toBe(true)
    expect(res.logs).toHaveLength(1)
    const calledUrl = String(fetchMock.mock.calls[0][0])
    expect(calledUrl).toContain('/plugin-logs?')
    expect(calledUrl).toContain('side=host')
    expect(calledUrl).toContain('level=info')
    expect(calledUrl).toContain('plugin=wall')
    expect(calledUrl).toContain('limit=50')
    expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('GET')

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, reason: 'denied' }), { status: 403 }),
    )
    const errRes = await tuiFetchPluginLogs()
    expect(errRes).toEqual({ ok: false, logs: [], reason: 'denied' })

    fetchMock.mockRejectedValueOnce(new Error('offline'))
    const netRes = await tuiFetchPluginLogs()
    expect(netRes).toEqual({ ok: false, logs: [], reason: 'offline' })
  })

  it('posts a single log entry silently without throwing or calling logPlugin on failure', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch

    const entry = {
      id: 'ui-1',
      ts: 123,
      side: 'ui' as const,
      level: 'info' as const,
      stage: 'runtime' as const,
      message: 'hello',
    }
    const authSpy = vi.spyOn(transport, 'hostAuthHeaders').mockReturnValue({
      'X-WAW-Token': 'tok-123',
    })
    expect(await tuiPostPluginLog(entry)).toBe(true)
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'X-WAW-Token': 'tok-123',
    })
    expect(JSON.parse(String(init.body))).toEqual(entry)

    authSpy.mockReturnValue({})
    fetchMock.mockResolvedValueOnce(new Response('err', { status: 500 }))
    expect(await tuiPostPluginLog(entry)).toBe(false)
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toEqual({
      'Content-Type': 'application/json',
    })

    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    expect(await tuiPostPluginLog(entry)).toBe(false)

    expect(getPluginLogs()).toHaveLength(0)
  })

  it('clears plugin logs via DELETE and reports errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, reason: 'readonly' }), { status: 500 }),
      )
      .mockRejectedValueOnce(new Error('down'))
    globalThis.fetch = fetchMock as typeof fetch

    expect(await tuiClearPluginLogs()).toEqual({ ok: true })
    expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('DELETE')
    expect(await tuiClearPluginLogs()).toEqual({ ok: false, reason: 'readonly' })
    expect(await tuiClearPluginLogs()).toEqual({ ok: false, reason: 'down' })
  })
})

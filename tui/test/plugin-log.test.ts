import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PLUGIN_LOG_CAPACITY,
  PLUGIN_LOG_LEVELS,
  PLUGIN_LOG_MAX_BYTES,
  PLUGIN_LOG_SIDES,
  PLUGIN_LOG_STAGES,
  clipText,
  createPluginLogStore,
  normalizeTimestamp,
  sanitizePluginLogEntry,
  sanitizePluginLogText,
} from '../src/plugin/plugin-log.js'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-plugin-log-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('plugin-log contract & helpers', () => {
  it('exports canonical contract literals and defaults', () => {
    expect(PLUGIN_LOG_CAPACITY).toBe(500)
    expect(PLUGIN_LOG_MAX_BYTES).toBe(512 * 1024)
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

  it('normalizes numeric and ISO timestamps and falls back on invalid inputs', () => {
    const iso = '2026-12-30T07:00:00.000Z'
    expect(normalizeTimestamp(iso)).toBe(Date.parse(iso))
    expect(normalizeTimestamp(1700000000123.6)).toBe(1700000000124)

    const before = Date.now()
    const fallback = normalizeTimestamp('not-a-date')
    const after = Date.now()
    expect(fallback).toBeGreaterThanOrEqual(before)
    expect(fallback).toBeLessThanOrEqual(after)
    expect(normalizeTimestamp(-1)).toBeGreaterThanOrEqual(before)
  })

  it('redacts tokens, auth headers, api keys, and base64 data URLs while preserving safe fields', () => {
    const dataUrl = `data:image/png;base64,${'A'.repeat(64)}`
    const raw = [
      'X-WAW-Token: secret-waw-123',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      'url=http://127.0.0.1:5191/plugin-files?token=query-secret&apiKey=my-api-key&api_key=snake-key',
      'key=sk-1234567890abcdefXYZ',
      'hasToken: true',
      `img=${dataUrl}`,
    ].join(' | ')

    const redacted = sanitizePluginLogText(raw)
    expect(redacted).not.toContain('secret-waw-123')
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(redacted).not.toContain('query-secret')
    expect(redacted).not.toContain('my-api-key')
    expect(redacted).not.toContain('snake-key')
    expect(redacted).not.toContain('1234567890abcdefXYZ')
    expect(redacted).not.toContain('AAAA')
    expect(redacted).toContain('X-WAW-Token: [REDACTED]')
    expect(redacted).toContain('Authorization: Bearer [REDACTED]')
    expect(redacted).toContain('token=[REDACTED]')
    expect(redacted).toContain('apiKey=[REDACTED]')
    expect(redacted).toContain('api_key=[REDACTED]')
    expect(redacted).toContain('sk-[REDACTED]')
    expect(redacted).toContain('hasToken: true')
    expect(redacted).toContain(`[redacted-data-url; len=${dataUrl.length}]`)
  })

  it('clips oversized message and detail fields with truncation marker', () => {
    const longMsg = 'm'.repeat(700)
    const longDetail = 'd'.repeat(5000)
    const entry = sanitizePluginLogEntry(
      {
        side: 'ui',
        level: 'error',
        stage: 'eval',
        plugin: '  wallpaper  ',
        message: longMsg,
        detail: longDetail,
        durationMs: 12.7,
      },
      'fallback-1',
    )

    expect(entry.id).toBe('fallback-1')
    expect(entry.plugin).toBe('wallpaper')
    expect(entry.message.length).toBe(500)
    expect(entry.message.endsWith('…[truncated]')).toBe(true)
    expect(entry.detail?.length).toBe(4000)
    expect(entry.detail?.endsWith('…[truncated]')).toBe(true)
    expect(entry.durationMs).toBe(13)
    expect(clipText('short', 10)).toBe('short')
  })

  it('omits empty plugin names and invalid durationMs values', () => {
    const entry = sanitizePluginLogEntry(
      {
        side: 'host',
        level: 'info',
        stage: 'discover',
        plugin: '   ',
        message: 'scanned',
        durationMs: -5,
      },
      'id-2',
    )
    expect(entry.plugin).toBeUndefined()
    expect(entry.durationMs).toBeUndefined()
  })
})

describe('createPluginLogStore', () => {
  it('enforces bounded ring buffer capacity for both custom and default limits', () => {
    const small = createPluginLogStore({ capacity: 5 })
    for (let i = 1; i <= 8; i++) {
      small.log({ level: 'info', stage: 'discover', message: `entry-${i}` })
    }
    expect(small.size()).toBe(5)
    expect(small.query().map((e) => e.message)).toEqual([
      'entry-4',
      'entry-5',
      'entry-6',
      'entry-7',
      'entry-8',
    ])

    const def = createPluginLogStore()
    for (let i = 1; i <= PLUGIN_LOG_CAPACITY + 25; i++) {
      def.log({ level: 'debug', stage: 'runtime', message: `msg-${i}` })
    }
    expect(def.size()).toBe(PLUGIN_LOG_CAPACITY)
    expect(def.query()[0]?.message).toBe('msg-26')
    expect(def.query()[PLUGIN_LOG_CAPACITY - 1]?.message).toBe(`msg-${PLUGIN_LOG_CAPACITY + 25}`)
  })

  it('defaults log() to host side and ingest() to ui side while sanitizing both', () => {
    const store = createPluginLogStore()
    const hostEntry = store.log({
      level: 'info',
      stage: 'fetch',
      message: 'X-WAW-Token: top-secret',
    })
    const uiEntry = store.ingest({
      level: 'error',
      stage: 'mount',
      plugin: 'wallpaper',
      ts: '2026-12-30T07:05:00.000Z',
      message: `bad data:image/png;base64,${'B'.repeat(40)}`,
    })

    expect(hostEntry.side).toBe('host')
    expect(hostEntry.message).not.toContain('top-secret')
    expect(uiEntry.side).toBe('ui')
    expect(uiEntry.ts).toBe(Date.parse('2026-12-30T07:05:00.000Z'))
    expect(uiEntry.message).toContain('[redacted-data-url; len=')
  })

  it('filters by side, level, stage, plugin substring (case-insensitive), and limit in ascending order', () => {
    const store = createPluginLogStore({ capacity: 20 })
    store.log({ level: 'info', stage: 'discover', plugin: 'alpha', message: 'h1' })
    store.ingest({ level: 'error', stage: 'mount', plugin: 'Wallpaper-Plus', message: 'u1' })
    store.ingest({ level: 'warn', stage: 'mount', plugin: 'wallpaper', message: 'u2' })
    store.ingest({ level: 'error', stage: 'mount', plugin: 'wallpaper', message: 'u3' })
    store.ingest({ level: 'error', stage: 'extras', plugin: 'wallpaper', message: 'u4' })
    store.ingest({ level: 'error', stage: 'mount', plugin: 'wallpaper', message: 'u5' })

    expect(
      store
        .query({
          side: 'ui',
          level: 'error',
          stage: 'mount',
          plugin: 'WALL',
          limit: 2,
        })
        .map((e) => e.message),
    ).toEqual(['u3', 'u5'])
  })

  it('persists JSONL, backfills valid lines skipping corrupt ones, rotates over maxBytes, and clears files', () => {
    const dir = makeTempDir()
    const filePath = join(dir, 'logs', 'plugins.jsonl')
    mkdirSync(join(dir, 'logs'), { recursive: true })
    writeFileSync(
      filePath,
      [
        JSON.stringify({
          id: 'old-1',
          ts: 1000,
          side: 'host',
          level: 'info',
          stage: 'discover',
          message: 'old',
        }),
        '{not-valid-json',
        '',
        JSON.stringify({
          id: 'old-2',
          ts: 2000,
          side: 'ui',
          level: 'warn',
          stage: 'fetch',
          message: 'warned',
        }),
        '',
      ].join('\n'),
      'utf8',
    )

    const store = createPluginLogStore({ capacity: 10, filePath, maxBytes: 420 })
    expect(store.size()).toBe(2)
    expect(store.query().map((e) => e.id)).toEqual(['old-1', 'old-2'])

    for (let i = 0; i < 6; i++) {
      store.log({
        level: 'info',
        stage: 'runtime',
        plugin: 'demo',
        message: `payload-${i}-${'x'.repeat(80)}`,
      })
    }

    expect(existsSync(filePath)).toBe(true)
    expect(existsSync(`${filePath}.1`)).toBe(true)

    const reloaded = createPluginLogStore({ capacity: 10, filePath })
    expect(reloaded.size()).toBeGreaterThan(0)
    expect(reloaded.query().at(-1)?.message).toContain('payload-5-')

    store.clear()
    expect(store.size()).toBe(0)
    expect(readFileSync(filePath, 'utf8')).toBe('')
    expect(existsSync(`${filePath}.1`)).toBe(false)
  })

  it('never throws when filePath points to an unwritable directory', () => {
    const dir = makeTempDir()
    const store = createPluginLogStore({ filePath: dir })
    expect(() => {
      store.log({ level: 'error', stage: 'runtime', message: 'still in memory' })
    }).not.toThrow()
    expect(store.size()).toBe(1)
    expect(store.query()[0]?.message).toBe('still in memory')
    expect(() => store.clear()).not.toThrow()
    expect(store.size()).toBe(0)
  })
})

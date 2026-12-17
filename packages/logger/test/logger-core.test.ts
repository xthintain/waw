import { Writable } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import pino from 'pino'
import type { Logger } from 'pino'

const ENV_KEYS = [
  'LOG_ENABLED',
  'LOG_LEVEL',
  'LOG_LAYERS',
  'LOG_DETAIL',
  'LOG_SERVICE',
  'LOG_FILE',
  'LOG_ROTATE',
  'LOG_DEST',
  'LOG_HTTP_DETAIL',
  'LOG_LLM_DETAIL',
] as const

let savedEnv: Record<string, string | undefined> = {}

beforeAll(() => {
  savedEnv = {}
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  vi.resetModules()
})

afterAll(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

async function loadCore(
  env: Partial<Record<(typeof ENV_KEYS)[number], string>>,
): Promise<typeof import('../src/logger-core')> {
  for (const key of ENV_KEYS) delete process.env[key]
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) process.env[key] = value
  }
  vi.resetModules()
  return import('../src/logger-core')
}

describe('logger env parsing', () => {
  it('filters by layer whitelist and per-layer detail override', async () => {
    const core = await loadCore({
      LOG_ENABLED: 'true',
      LOG_LEVEL: 'debug',
      LOG_LAYERS: 'http, llm',
      LOG_DETAIL: 'summary',
      LOG_HTTP_DETAIL: 'trace',
    })
    expect(core.isLayerEnabled('http')).toBe(true)
    expect(core.isLayerEnabled('llm')).toBe(true)
    expect(core.isLayerEnabled('db')).toBe(false)
    expect(core.isLayerEnabled()).toBe(true)
    expect(core.detailFor('http')).toBe('trace')
    expect(core.detailFor('llm')).toBe('summary')
    expect(core.detailFor()).toBe('summary')
  })

  it('defaults to basic detail and ignores invalid values', async () => {
    const core = await loadCore({
      LOG_DETAIL: 'verbose',
      LOG_HTTP_DETAIL: 'nope',
      LOG_LEVEL: 'not-a-level',
    })
    expect(core.detailFor()).toBe('basic')
    expect(core.detailFor('http')).toBe('basic')
    expect(core.isLayerEnabled('http')).toBe(true)
  })

  it('disables business logs when LOG_ENABLED=false or LOG_LEVEL=silent', async () => {
    const disabled = await loadCore({ LOG_ENABLED: 'false' })
    expect(disabled.isLayerEnabled()).toBe(false)
    expect(disabled.isLayerEnabled('http')).toBe(false)

    const silent = await loadCore({ LOG_LEVEL: 'silent' })
    expect(silent.isLayerEnabled('http')).toBe(false)
  })
})

describe('PinoLoggerService adapter', () => {
  type Recorded = { level: string; args: unknown[] }

  function recordingLogger(records: Recorded[]): Logger {
    const make =
      (level: string) =>
      (...args: unknown[]): void => {
        records.push({ level, args })
      }
    return {
      trace: make('trace'),
      debug: make('debug'),
      info: make('info'),
      warn: make('warn'),
      error: make('error'),
      fatal: make('fatal'),
    } as unknown as Logger
  }

  it('maps Nest LoggerService methods onto pino levels with context/trace fields', async () => {
    const core = await loadCore({})
    const records: Recorded[] = []
    const service = new core.PinoLoggerService(recordingLogger(records))
    service.log('hello', 'Ctx')
    service.warn('careful', 'Ctx')
    service.debug('dbg', 'Ctx')
    service.verbose('trace-me', 'Ctx')
    service.error('boom', 'stack-line', 'Ctx')
    expect(records).toEqual([
      { level: 'info', args: [{ context: 'Ctx' }, 'hello'] },
      { level: 'warn', args: [{ context: 'Ctx' }, 'careful'] },
      { level: 'debug', args: [{ context: 'Ctx' }, 'dbg'] },
      { level: 'trace', args: [{ context: 'Ctx' }, 'trace-me'] },
      { level: 'error', args: [{ context: 'Ctx', trace: 'stack-line' }, 'boom'] },
    ])
  })
})

describe('log redaction contract', () => {
  it('redacts credentials via the exported paths and censor', async () => {
    const core = await loadCore({})
    expect(core.REDACT_PATHS).toContain('apiKey')
    expect(core.REDACT_PATHS).toContain('*.authorization')
    const lines: string[] = []
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(String(chunk))
        callback()
      },
    })
    const logger = pino(
      {
        level: 'info',
        redact: { paths: [...core.REDACT_PATHS], censor: core.REDACT_CENSOR },
      },
      stream,
    )
    logger.info(
      {
        apiKey: 'sk-secret',
        nested: { authorization: 'Bearer abc', ok: 'visible' },
      },
      'redaction check',
    )
    expect(lines).toHaveLength(1)
    const out = lines[0] ?? ''
    expect(out).toContain(core.REDACT_CENSOR)
    expect(out).not.toContain('sk-secret')
    expect(out).not.toContain('Bearer abc')
    expect(out).toContain('visible')
    expect(out).toContain('redaction check')
  })
})

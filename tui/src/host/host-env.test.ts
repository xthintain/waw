import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyHostEnv } from './host-env.js'

const roots: string[] = []

function setup(config?: Record<string, unknown>): { home: string; env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), 'waw-host-env-'))
  roots.push(home)
  const env: NodeJS.ProcessEnv = {
    PATH: `/usr/bin${delimiter}/bin`,
    XDG_CONFIG_HOME: join(home, 'config'),
  }
  if (config) {
    mkdirSync(join(home, 'config', 'waw'), { recursive: true })
    writeFileSync(join(home, 'config', 'waw', 'desktop.json'), JSON.stringify(config), 'utf8')
  }
  return { home, env }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('applyHostEnv', () => {
  it('puts the user tool directories before the inherited PATH', () => {
    const { home, env } = setup()
    applyHostEnv({ env, home })
    const entries = (env.PATH ?? '').split(delimiter)
    expect(entries.slice(0, 3)).toEqual([
      join(home, '.waw', 'bin'),
      join(home, '.local', 'bin'),
      join(home, 'go', 'bin'),
    ])
    expect(entries).toContain('/usr/bin')
    expect(entries.indexOf('/usr/bin')).toBeGreaterThan(2)
  })

  it('reads searxngUrl from desktop.json when the environment has none', () => {
    const { home, env } = setup({ webkitDmabuf: true, searxngUrl: 'http://127.0.0.1:8088' })
    applyHostEnv({ env, home })
    expect(env.SEARXNG_URL).toBe('http://127.0.0.1:8088')
  })

  it('never overrides an explicit SEARXNG_URL', () => {
    const { home, env } = setup({ searxngUrl: 'http://127.0.0.1:8088' })
    env.SEARXNG_URL = 'http://search.internal:9999/'
    applyHostEnv({ env, home })
    expect(env.SEARXNG_URL).toBe('http://search.internal:9999/')
  })

  it('leaves SEARXNG_URL unset when there is no config and no environment value', () => {
    const { home, env } = setup()
    applyHostEnv({ env, home })
    expect(env.SEARXNG_URL).toBeUndefined()
  })
})

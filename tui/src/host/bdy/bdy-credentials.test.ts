/**
 * App credentials live in bdy-core's own config file, so the tests that matter
 * are the ones about not losing what the Go side wrote there: tokens and
 * unknown keys must survive a save, env-provided keys must win, and a broken
 * file must never be silently replaced.
 */
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  configHome,
  configPath,
  CredentialError,
  readCredentialState,
  saveCredentials,
} from './bdy-credentials.js'

const ENV_NAMES = [
  'BDY_APP_KEY',
  'BDY_SECRET_KEY',
  'BDY_ACCESS_TOKEN',
  'BDY_REFRESH_TOKEN',
  'BDY_TOKEN_EXPIRES_AT',
  'BDY_TOKEN_EXPIRES_IN',
] as const

const saved = new Map<string, string | undefined>()
let dir: string
let stops = 0
const core = {
  async stopAndWait(): Promise<void> {
    stops += 1
  },
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'waw-bdy-cred-'))
  for (const name of ENV_NAMES) {
    saved.set(name, process.env[name])
    delete process.env[name]
  }
  stops = 0
})

afterEach(() => {
  for (const name of ENV_NAMES) {
    const value = saved.get(name)
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  saved.clear()
})

async function writeConfig(value: unknown): Promise<void> {
  await mkdir(configHome(dir), { recursive: true })
  await writeFile(configPath(dir), `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

async function readConfig(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(configPath(dir), 'utf8')) as Record<string, unknown>
}

describe('credentials', () => {
  it('saves app keys and keeps everything the Go side wrote', async () => {
    await writeConfig({
      app_key: '',
      secret_key: '',
      access_token: 'token-1',
      refresh_token: 'refresh-1',
      expires_at: new Date(Date.now() + 10 * 86_400_000).toISOString(),
      custom: 'keep-me',
    })

    const state = await saveCredentials(core, dir, {
      appKey: 'app-abcdefgh',
      secretKey: 'secret-12345678',
    })

    expect(stops).toBe(1)
    expect(await readConfig()).toMatchObject({
      app_key: 'app-abcdefgh',
      secret_key: 'secret-12345678',
      access_token: 'token-1',
      refresh_token: 'refresh-1',
      custom: 'keep-me',
    })
    expect(state.hasApp).toBe(true)
    expect(state.appSource).toBe('file')
    expect(state.token.valid).toBe(true)
    // Windows has no POSIX permission bits to assert; the Node side applies an
    // ACL there (see the project's bdy notes), which this test cannot inspect.
    if (process.platform !== 'win32') {
      const mode = (await stat(configPath(dir))).mode & 0o777
      expect(mode).toBe(0o600)
    }
    expect((await stat(configHome(dir))).isDirectory()).toBe(true)
  })

  it('masks saved values', async () => {
    const state = await saveCredentials(core, dir, {
      appKey: 'app-abcdefgh',
      secretKey: 'secret-12345678',
    })
    expect(state.appKeyHint).toBe('••••efgh')
    expect(state.secretKeyHint).toBe('••••5678')
    expect(JSON.stringify(state)).not.toContain('app-abcdefgh')
    expect(JSON.stringify(state)).not.toContain('12345678')
  })

  it('refuses to write while env credentials would win', async () => {
    process.env.BDY_APP_KEY = 'env-key-1234'
    await expect(
      saveCredentials(core, dir, { appKey: 'a', secretKey: 'b' }),
    ).rejects.toBeInstanceOf(CredentialError)
    expect(stops).toBe(0)

    const state = await readCredentialState(dir)
    expect(state.appSource).toBe('env')
    expect(state.hasApp).toBe(false)
    expect(state.appKeyHint).toBe('••••1234')
  })

  it('refuses to replace a config file it cannot parse', async () => {
    await mkdir(configHome(dir), { recursive: true })
    await writeFile(configPath(dir), '{not json', 'utf8')
    await expect(saveCredentials(core, dir, { appKey: 'a', secretKey: 'b' })).rejects.toThrow(
      /无法解析/,
    )
    expect(await readFile(configPath(dir), 'utf8')).toBe('{not json')
  })

  it('treats a token inside the five-minute margin as expired', async () => {
    await writeConfig({
      app_key: 'k',
      secret_key: 's',
      access_token: 'tok',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    })
    const state = await readCredentialState(dir)
    expect(state.token.present).toBe(true)
    expect(state.token.valid).toBe(false)
  })

  it('prefers BDY_ACCESS_TOKEN over the file token', async () => {
    await writeConfig({
      access_token: 'file-token',
      expires_at: new Date(Date.now() - 86_400_000).toISOString(),
    })
    process.env.BDY_ACCESS_TOKEN = 'env-token'
    const state = await readCredentialState(dir)
    expect(state.token.source).toBe('env')
    expect(state.token.valid).toBe(true)
  })

  it('accepts an unexpired temporary read-only grant', async () => {
    await mkdir(configHome(dir), { recursive: true })
    await writeFile(
      join(configHome(dir), 'temporary.json'),
      JSON.stringify({
        temporary: true,
        read_only: true,
        access_token: 'temp-token',
        temporary_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
      'utf8',
    )
    const state = await readCredentialState(dir)
    expect(state.token.source).toBe('temporary')
    expect(state.token.valid).toBe(true)
  })
})

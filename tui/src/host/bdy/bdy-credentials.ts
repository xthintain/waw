/**
 * The Baidu app credentials behind the netdisk QR login.
 *
 * The file is bdy-core's own — `<configDir>/bdy/config.json` under
 * `BDY_CONFIG_HOME` — so anything written here is read by the Go child on its
 * next call. Two rules keep the two writers from fighting:
 *
 * 1. Only `app_key` / `secret_key` are ever changed. Tokens, the temporary
 *    read-only grant and unknown keys are preserved byte-for-byte (as parsed),
 *    because a QR login writes them from the Go side.
 * 2. The child is stopped and awaited first. Go re-loads the file per RPC, but
 *    a background flush it started earlier holds an old copy and would `Save()`
 *    it over the new keys.
 *
 * Values never leave this module in clear text: the UI gets a masked tail, and
 * errors carry paths, not secrets.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from '../../local/atomic-rename.js'
import { restrictToCurrentUser } from '../../local/fs-perms.js'

/** Only the part of the core this module uses, so tests need no process. */
export type StoppableCore = { stopAndWait(): Promise<void> }

export type AppSource = 'env' | 'file' | 'missing'
export type TokenSource = 'env' | 'temporary' | 'file' | 'none'

export type CredentialState = {
  hasApp: boolean
  appSource: AppSource
  /** Masked tails — never the values themselves. */
  appKeyHint: string
  secretKeyHint: string
  token: {
    present: boolean
    valid: boolean
    /** RFC3339, or '' when unknown (an env token without an expiry). */
    expiresAt: string
    source: TokenSource
  }
}

type RawConfig = Record<string, unknown>

const ENV_APP = ['BDY_APP_KEY', 'BDY_SECRET_KEY'] as const
/** Go treats a token as expired five minutes before `expires_at`. */
const EXPIRY_MARGIN_MS = 5 * 60_000

/** Serialises saves so two dialogs cannot interleave a stop + write. */
let chain: Promise<unknown> = Promise.resolve()

export function configHome(configDir: string): string {
  return join(configDir, 'bdy')
}

export function configPath(configDir: string): string {
  return join(configHome(configDir), 'config.json')
}

export function temporaryPath(configDir: string): string {
  return join(configHome(configDir), 'temporary.json')
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function hint(value: string): string {
  if (!value) return ''
  return value.length > 8 ? `••••${value.slice(-4)}` : '••••'
}

function parse(raw: string | null): { config: RawConfig; malformed: boolean } {
  if (!raw) return { config: {}, malformed: false }
  try {
    const value = JSON.parse(raw) as unknown
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return { config: value as RawConfig, malformed: false }
    }
    return { config: {}, malformed: true }
  } catch {
    return { config: {}, malformed: true }
  }
}

async function readJson(path: string): Promise<{ config: RawConfig; malformed: boolean }> {
  try {
    return parse(await readFile(path, 'utf8'))
  } catch {
    return { config: {}, malformed: false }
  }
}

function timeValue(value: unknown): number {
  if (typeof value !== 'string' || !value) return 0
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : 0
}

/**
 * The token bdy-core would actually use, following its own precedence:
 * `BDY_ACCESS_TOKEN` → an unexpired temporary read-only grant → config.json.
 */
function activeToken(
  file: RawConfig,
  temporary: RawConfig,
): { access: string; refresh: string; expiresAtMs: number; source: TokenSource } {
  const envToken = text(process.env.BDY_ACCESS_TOKEN)
  if (envToken) {
    const raw = text(process.env.BDY_TOKEN_EXPIRES_AT)
    const seconds = Number(text(process.env.BDY_TOKEN_EXPIRES_IN))
    const expiresAtMs = raw
      ? Date.parse(raw)
      : Number.isFinite(seconds) && seconds > 0
        ? Date.now() + seconds * 1_000
        : Date.now() + 30 * 24 * 3_600_000
    return {
      access: envToken,
      refresh: text(process.env.BDY_REFRESH_TOKEN),
      expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : 0,
      source: 'env',
    }
  }
  const tempAccess = text(temporary['access_token'])
  const tempExpiry = timeValue(temporary['temporary_expires_at'])
  if (
    temporary['temporary'] === true &&
    temporary['read_only'] === true &&
    tempAccess &&
    tempExpiry > Date.now()
  ) {
    return {
      access: tempAccess,
      refresh: text(temporary['refresh_token']),
      expiresAtMs: tempExpiry,
      source: 'temporary',
    }
  }
  return {
    access: text(file['access_token']),
    refresh: text(file['refresh_token']),
    expiresAtMs: timeValue(file['expires_at']),
    source: text(file['access_token']) ? 'file' : 'none',
  }
}

export async function readCredentialState(configDir: string): Promise<CredentialState> {
  const [file, temporary] = await Promise.all([
    readJson(configPath(configDir)),
    readJson(temporaryPath(configDir)),
  ])
  const envKey = text(process.env.BDY_APP_KEY)
  const envSecret = text(process.env.BDY_SECRET_KEY)
  const fileKey = text(file.config['app_key'])
  const fileSecret = text(file.config['secret_key'])
  const appKey = envKey || fileKey
  const secretKey = envSecret || fileSecret

  const token = activeToken(file.config, temporary.config)
  const expired = token.access
    ? !token.expiresAtMs || Date.now() >= token.expiresAtMs - EXPIRY_MARGIN_MS
    : Boolean(token.refresh) && (!token.expiresAtMs || Date.now() >= token.expiresAtMs)
  return {
    hasApp: Boolean(appKey && secretKey),
    appSource: envKey || envSecret ? 'env' : appKey || secretKey ? 'file' : 'missing',
    appKeyHint: hint(appKey),
    secretKeyHint: hint(secretKey),
    token: {
      present: Boolean(token.access),
      valid: Boolean(token.access) && !expired,
      expiresAt: token.expiresAtMs ? new Date(token.expiresAtMs).toISOString() : '',
      source: token.source,
    },
  }
}

export class CredentialError extends Error {}

/**
 * Store the app credentials, leaving every other field untouched.
 *
 * Runs inside one module-wide promise: the stop, the read and the write must
 * not interleave with another save.
 */
export function saveCredentials(
  core: StoppableCore,
  configDir: string,
  input: { appKey: string; secretKey: string },
): Promise<CredentialState> {
  const appKey = input.appKey.trim()
  const secretKey = input.secretKey.trim()
  const run = async (): Promise<CredentialState> => {
    if (!appKey || !secretKey) throw new CredentialError('AppKey 与 SecretKey 都要填写')
    if (appKey.length > 200 || secretKey.length > 200) {
      throw new CredentialError('AppKey / SecretKey 过长，请确认粘贴的是百度开发者应用的凭据')
    }
    const fromEnv = ENV_APP.filter((name) => text(process.env[name]))
    if (fromEnv.length > 0) {
      throw new CredentialError(
        `${fromEnv.join(' / ')} 已在环境变量中设置并优先于配置文件；请先取消环境变量再在设置里填写。`,
      )
    }
    // A background flush may still hold the pre-edit config in memory.
    await core.stopAndWait()
    const path = configPath(configDir)
    const { config: current, malformed } = await readJson(path)
    if (malformed) {
      throw new CredentialError(`配置文件无法解析，未写入任何内容：${path}`)
    }
    const next: RawConfig = { ...current, app_key: appKey, secret_key: secretKey }
    await mkdir(configHome(configDir), { recursive: true, mode: 0o700 })
    const tmp = `${path}.tmp`
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
    await renameWithRetry(tmp, path)
    // mode 0600 is a no-op on Windows; pin the file to the current user's ACL.
    restrictToCurrentUser(path)
    return readCredentialState(configDir)
  }
  const next = chain.then(run, run)
  chain = next.catch(() => undefined)
  return next
}

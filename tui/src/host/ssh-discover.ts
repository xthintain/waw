/**
 * Scan local ~/.ssh/config + private keys for the desktop Remote Agent settings.
 * Used by tui-host GET /ssh/discover so Vite browser preview can see real hosts
 * (Tauri still prefers its native ssh_discover command).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'

export type SshConfigHost = {
  alias: string
  hostName?: string | null
  user?: string | null
  port?: number | null
  identityFile?: string | null
  /** True after a successful remote probe (home/list); stored in meta.sqlite. */
  verified?: boolean
}

export type SshPrivateKey = {
  name: string
  path: string
  encrypted: boolean
}

export type SshDiscoverResult = {
  sshDir: string
  configPath?: string | null
  hosts: SshConfigHost[]
  keys: SshPrivateKey[]
  warnings: string[]
}

function expandTilde(raw: string, home: string): string {
  const trimmed = raw.trim().replace(/^["']|["']$/g, '')
  if (trimmed === '~') return home
  if (trimmed.startsWith('~/')) return join(home, trimmed.slice(2))
  return trimmed
}

/** Parse OpenSSH config Host blocks (skips Host *; first alias wins on multi-alias lines). */
export function parseSshConfig(text: string, home: string): SshConfigHost[] {
  const hosts: SshConfigHost[] = []
  let current: SshConfigHost | null = null

  const flush = () => {
    if (current && current.alias && current.alias !== '*') hosts.push(current)
    current = null
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = (rawLine.split('#')[0] ?? '').trim()
    if (!line) continue
    const parts = line.split(/\s+/)
    const key = parts[0] ?? ''
    const value = parts.slice(1).join(' ')
    if (!key) continue

    if (/^Host$/i.test(key)) {
      flush()
      const alias = value.split(/\s+/).find((a) => a && a !== '*') ?? ''
      if (!alias) {
        current = null
        continue
      }
      current = {
        alias,
        hostName: null,
        user: null,
        port: null,
        identityFile: null,
      }
      continue
    }

    if (!current) continue
    if (/^HostName$/i.test(key)) current.hostName = value
    else if (/^User$/i.test(key)) current.user = value
    else if (/^Port$/i.test(key)) {
      const p = Number(value)
      if (Number.isFinite(p) && p > 0) current.port = p
    } else if (/^IdentityFile$/i.test(key)) {
      current.identityFile = expandTilde(value, home)
    }
  }
  flush()
  return hosts
}

function looksLikePrivateKey(path: string): SshPrivateKey | null {
  const name = basename(path)
  if (
    name.endsWith('.pub') ||
    name === 'config' ||
    name === 'authorized_keys' ||
    name.startsWith('known_hosts')
  ) {
    return null
  }
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size === 0 || st.size > 64 * 1024) return null
    const head = readFileSync(path, 'utf8')
    const trimmed = head.trimStart()
    if (!trimmed.startsWith('-----BEGIN') || !trimmed.includes('PRIVATE KEY')) return null
    // PEM: ENCRYPTED. OpenSSH: kdf "bcrypt" appears as base64 "YmNyeXB0" (plain "none" keys lack it).
    const encrypted =
      trimmed.includes('ENCRYPTED') ||
      trimmed.includes('Proc-Type: 4,ENCRYPTED') ||
      (trimmed.includes('OPENSSH PRIVATE KEY') && trimmed.includes('YmNyeXB0'))
    return { name, path: isAbsolute(path) ? path : join(path), encrypted }
  } catch {
    return null
  }
}

function listPrivateKeys(dir: string): SshPrivateKey[] {
  try {
    const keys: SshPrivateKey[] = []
    for (const name of readdirSync(dir)) {
      const found = looksLikePrivateKey(join(dir, name))
      if (found) keys.push(found)
    }
    keys.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    return keys
  } catch {
    return []
  }
}

export function discoverLocalSsh(): SshDiscoverResult {
  const home = homedir()
  const sshDir = join(home, '.ssh')
  const warnings: string[] = []

  if (!existsSync(sshDir)) {
    warnings.push(`未找到 ${sshDir}，将使用空列表`)
    return { sshDir, configPath: null, hosts: [], keys: [], warnings }
  }

  const configPath = join(sshDir, 'config')
  let hosts: SshConfigHost[] = []
  let configPathOut: string | null = null
  if (existsSync(configPath)) {
    configPathOut = configPath
    try {
      hosts = parseSshConfig(readFileSync(configPath, 'utf8'), home)
    } catch (err) {
      warnings.push(`无法读取 SSH config：${err instanceof Error ? err.message : String(err)}`)
    }
  } else {
    warnings.push('未找到 ~/.ssh/config')
  }

  const keys = listPrivateKeys(sshDir)
  if (keys.length === 0) warnings.push('未在 ~/.ssh 发现可用私钥')

  return { sshDir, configPath: configPathOut, hosts, keys, warnings }
}

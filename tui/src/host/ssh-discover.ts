/**
 * Scan local ~/.ssh/config + private keys for the desktop Remote Agent settings.
 * Used by tui-host GET /ssh/discover so Vite browser preview can see real hosts
 * (Tauri still prefers its native ssh_discover command).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'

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

/**
 * Parse OpenSSH config Host blocks.
 *
 * - `Host a b` defines both aliases; each is a connectable name, so both are
 *   emitted (the UI used to show only `a`).
 * - `Host *` is a default block, not a destination.
 * - Settings inside a `Match` block are conditional and cannot be evaluated
 *   here, so they are skipped rather than applied to the preceding Host.
 */
export function parseSshConfig(text: string, home: string): SshConfigHost[] {
  const hosts: SshConfigHost[] = []
  let current: SshConfigHost | null = null
  let aliases: string[] = []
  let inMatch = false

  const flush = () => {
    if (current) {
      for (const alias of aliases) {
        hosts.push(alias === current.alias ? current : { ...current, alias })
      }
    }
    current = null
    aliases = []
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = (rawLine.split('#')[0] ?? '').trim()
    if (!line) continue
    const parts = line.split(/\s+/)
    const key = parts[0] ?? ''
    const value = parts.slice(1).join(' ')
    if (!key) continue

    if (/^Match$/i.test(key)) {
      // A Match block ends the Host block it follows; its settings are
      // conditional, so nothing after this line belongs to `current`.
      flush()
      inMatch = true
      continue
    }

    if (/^Host$/i.test(key)) {
      flush()
      inMatch = false
      aliases = value.split(/\s+/).filter((alias) => alias && alias !== '*')
      if (aliases.length === 0) continue
      current = {
        alias: aliases[0]!,
        hostName: null,
        user: null,
        port: null,
        identityFile: null,
      }
      continue
    }

    if (inMatch || !current) continue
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

/** The potentially-wildcarded file list `Include` names, relative to ~/.ssh. */
function expandInclude(pattern: string, home: string, sshDir: string): string[] {
  const expanded = expandTilde(pattern, home)
  const full = isAbsolute(expanded) ? expanded : join(sshDir, expanded)
  if (!full.includes('*')) return existsSync(full) ? [full] : []
  // Split with the platform's own rules: `join` on Windows emits `\`, so a
  // hardcoded `lastIndexOf('/')` put the whole path in the directory slot and
  // no Include from `config.d/*` was ever found there.
  const dir = dirname(full)
  const base = basename(full)
  const patternRe = new RegExp(
    `^${base
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
  )
  try {
    return readdirSync(dir)
      .filter((name) => patternRe.test(name))
      .sort()
      .map((name) => join(dir, name))
  } catch {
    return []
  }
}

/**
 * Read a config file with its `Include` directives spliced in, the way
 * OpenSSH does. Without this, hosts defined in `~/.ssh/config.d/*` are simply
 * invisible. Depth and a visited set keep a cyclic include from looping.
 */
export function readSshConfigTree(
  path: string,
  home: string,
  sshDir: string,
  warnings: string[],
  seen = new Set<string>(),
  depth = 0,
): string {
  if (depth > 8 || seen.has(path)) {
    warnings.push(`SSH config Include 循环或层级过深：${path}`)
    return ''
  }
  seen.add(path)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (err) {
    warnings.push(`无法读取 ${path}：${err instanceof Error ? err.message : String(err)}`)
    return ''
  }
  const out: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const bare = (line.split('#')[0] ?? '').trim()
    const match = /^Include\s+(.+)$/i.exec(bare)
    if (!match) {
      out.push(line)
      continue
    }
    for (const pattern of (match[1] ?? '').split(/\s+/).filter(Boolean)) {
      const files = expandInclude(pattern, home, sshDir)
      if (files.length === 0) warnings.push(`SSH config Include 未匹配到文件：${pattern}`)
      for (const file of files) {
        out.push(readSshConfigTree(file, home, sshDir, warnings, seen, depth + 1))
      }
    }
  }
  return out.join('\n')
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
      hosts = parseSshConfig(readSshConfigTree(configPath, home, sshDir, warnings), home)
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

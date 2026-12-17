import { getTuiHostBase, hostAuthHeaders } from '../agent/tui-host-transport'
import { isTauriRuntime } from './isTauri'
import type { FsEntry } from './fs'

export type SshConfigHost = {
  alias: string
  hostName?: string | null
  user?: string | null
  port?: number | null
  identityFile?: string | null
  /** True after a successful remote probe; from meta.sqlite via tui-host. */
  verified?: boolean
}

export type SshKnownHost = SshConfigHost & {
  verified: boolean
  lastSeenAt?: number
  lastOkAt?: number | null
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

/** Last-resort stub when neither Tauri nor tui-host can scan ~/.ssh. */
const DEMO: SshDiscoverResult = {
  sshDir: '/home/me/.ssh',
  configPath: '/home/me/.ssh/config',
  hosts: [
    {
      alias: 'edge-dev',
      hostName: '10.0.0.2',
      user: 'oem',
      port: 22,
      identityFile: '/home/me/.ssh/id_ed25519',
    },
  ],
  keys: [
    { name: 'id_ed25519', path: '/home/me/.ssh/id_ed25519', encrypted: true },
    { name: 'id_rsa', path: '/home/me/.ssh/id_rsa', encrypted: false },
  ],
  warnings: ['无法连接 tui-host /ssh/discover，使用演示数据'],
}

function hostBase(): string {
  // Configured host base (`configureTuiHost` may move it off 5191); never a
  // hardcoded loopback port. Auth headers target the shell-managed host token.
  return getTuiHostBase()
}

function postHeaders(): Record<string, string> {
  return { 'content-type': 'application/json', ...hostAuthHeaders() }
}

/** Push key passphrase into tui-host (persists to meta.sqlite + unlocks ASKPASS). */
export async function syncSshPassphrase(passphrase: string): Promise<boolean> {
  // Blank input must never overwrite a stored secret: the host no longer returns
  // it, so a new window's empty field does not mean "clear it".
  if (!passphrase.trim()) return true
  try {
    const res = await fetch(`${hostBase()}/ssh/passphrase`, {
      method: 'POST',
      headers: postHeaders(),
      body: JSON.stringify({ passphrase }),
    })
    if (!res.ok) return false
    const data = (await res.json()) as { ok?: boolean }
    return data.ok !== false
  } catch {
    /* host may be down; browse/tool calls will retry with inline passphrase */
    return false
  }
}

export type SshSettingsPayload = {
  profile: Record<string, unknown> | null
  /** Whether meta.sqlite holds a passphrase; the secret itself is never returned. */
  hasPassphrase: boolean
  hosts: SshKnownHost[]
  updatedAt: number
}

/** Load SSH profile + known hosts from tui-host meta.sqlite. */
export async function fetchSshSettings(): Promise<SshSettingsPayload | null> {
  try {
    const res = await fetch(`${hostBase()}/ssh/settings`, {
      method: 'GET',
      headers: hostAuthHeaders(),
      cache: 'no-store',
    })
    if (!res.ok) return null
    const data = (await res.json()) as Partial<SshSettingsPayload> & { ok?: boolean }
    if (!data || data.ok === false) return null
    return {
      profile: (data.profile as Record<string, unknown> | null) ?? null,
      hasPassphrase: data.hasPassphrase === true,
      hosts: Array.isArray(data.hosts) ? (data.hosts as SshKnownHost[]) : [],
      updatedAt: Number(data.updatedAt) || 0,
    }
  } catch {
    return null
  }
}

/** Persist profile and/or passphrase into meta.sqlite via tui-host. */
export async function persistSshSettings(input: {
  profile?: Record<string, unknown>
  passphrase?: string
}): Promise<boolean> {
  try {
    const res = await fetch(`${hostBase()}/ssh/settings`, {
      method: 'POST',
      headers: postHeaders(),
      body: JSON.stringify(input),
    })
    if (!res.ok) return false
    const data = (await res.json()) as { ok?: boolean }
    return data.ok !== false
  } catch {
    return false
  }
}

/** Remote home via tui-host → waw-remote-agent RPC (not ssh command concat). */
export async function remoteHomeDir(host: string, passphrase?: string): Promise<string> {
  const res = await fetch(`${hostBase()}/remote/home`, {
    method: 'POST',
    headers: postHeaders(),
    body: JSON.stringify({
      host,
      ...(passphrase !== undefined ? { passphrase } : {}),
    }),
  })
  const data = (await res.json()) as { ok?: boolean; home?: string; message?: string }
  if (!res.ok || !data.ok || !data.home) {
    throw new Error(data.message || `remote home failed (${res.status})`)
  }
  return data.home
}

/** A mounted drive on a Windows remote, as the drive switcher shows it. */
export type RemoteDrive = { name: string; path: string }

/**
 * Mounted drives of a remote host (Windows; a POSIX host answers with `[]`).
 *
 * Windows keeps one root per drive, so the browser needs this list to offer a
 * drive switcher instead of pretending `C:/` is the whole filesystem.
 */
export async function remoteDrives(host: string, passphrase?: string): Promise<RemoteDrive[]> {
  const res = await fetch(`${hostBase()}/remote/drives`, {
    method: 'POST',
    headers: postHeaders(),
    body: JSON.stringify({
      host,
      ...(passphrase !== undefined ? { passphrase } : {}),
    }),
  })
  const data = (await res.json()) as {
    ok?: boolean
    drives?: RemoteDrive[]
    message?: string
  }
  if (!res.ok || !data.ok || !Array.isArray(data.drives)) {
    throw new Error(data.message || `remote drives failed (${res.status})`)
  }
  return data.drives
}

/** Remote directory listing via tui-host → waw-remote-agent RPC. */
export async function listRemoteDirectory(
  host: string,
  path: string,
  passphrase?: string,
): Promise<FsEntry[]> {
  const res = await fetch(`${hostBase()}/remote/list-dir`, {
    method: 'POST',
    headers: postHeaders(),
    body: JSON.stringify({
      host,
      path,
      ...(passphrase !== undefined ? { passphrase } : {}),
    }),
  })
  const data = (await res.json()) as {
    ok?: boolean
    entries?: FsEntry[]
    message?: string
  }
  if (!res.ok || !data.ok || !Array.isArray(data.entries)) {
    throw new Error(data.message || `remote list failed (${res.status})`)
  }
  return data.entries
}

async function discoverViaTuiHost(): Promise<SshDiscoverResult | null> {
  try {
    const res = await fetch(`${hostBase()}/ssh/discover`, {
      method: 'GET',
      headers: hostAuthHeaders(),
      cache: 'no-store',
    })
    if (!res.ok) return null
    const data = (await res.json()) as Partial<SshDiscoverResult> & { ok?: boolean }
    if (!data || data.ok === false || !Array.isArray(data.hosts) || !Array.isArray(data.keys)) {
      return null
    }
    return {
      sshDir: typeof data.sshDir === 'string' ? data.sshDir : '',
      configPath: data.configPath ?? null,
      hosts: data.hosts,
      keys: data.keys,
      warnings: Array.isArray(data.warnings) ? data.warnings : [],
    }
  } catch {
    return null
  }
}

/**
 * Prefer Tauri native scan; in Vite/browser, ask tui-host to read the real
 * ~/.ssh so Remote Agent settings list every Host — not the single demo alias.
 */
export async function discoverSsh(): Promise<SshDiscoverResult> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const native = await invoke<SshDiscoverResult>('ssh_discover')
      // Host scan upserts Hosts into meta.sqlite and returns verified flags.
      const viaHost = await discoverViaTuiHost()
      if (!viaHost) return native
      const verified = new Map(viaHost.hosts.map((h) => [h.alias, Boolean(h.verified)]))
      return {
        ...native,
        hosts: native.hosts.map((h) => ({
          ...h,
          verified: verified.get(h.alias) === true,
        })),
        warnings: [...(native.warnings ?? []), ...(viaHost.warnings ?? [])],
      }
    } catch (err) {
      // Desktop binary failed — still try host (same machine) before DEMO.
      const viaHost = await discoverViaTuiHost()
      if (viaHost) return viaHost
      const message = err instanceof Error ? err.message : String(err)
      return {
        sshDir: '',
        configPath: null,
        hosts: [],
        keys: [],
        warnings: [`SSH 发现失败：${message}`],
      }
    }
  }

  const viaHost = await discoverViaTuiHost()
  if (viaHost) return viaHost
  return structuredClone(DEMO)
}

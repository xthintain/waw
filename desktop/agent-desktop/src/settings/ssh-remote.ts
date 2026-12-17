import { useEffect, useState } from 'react'
import {
  discoverSsh,
  fetchSshSettings,
  persistSshSettings,
  syncSshPassphrase,
  type SshConfigHost,
  type SshDiscoverResult,
  type SshPrivateKey,
} from '../shell/ssh-discover'
import { pushNotice } from '../lib/app-notice'

export type SshAuthKind = 'sshConfig' | 'privateKey'

/** Active SSH remote profile (persisted in tui-host meta.sqlite). */
export type SshRemoteProfile = {
  name: string
  authKind: SshAuthKind
  /** sshConfig：Host 别名 */
  sshConfigHost: string
  host: string
  port: string
  user: string
  privateKeyPath: string
  remoteWorkspaceRoot: string
}

const PROFILE_KEY = 'waw:desktop:ssh-remote-profile'
const PASS_KEY = 'waw:desktop:ssh-remote-passphrase'
const listeners = new Set<() => void>()

export const DEFAULT_SSH_PROFILE: SshRemoteProfile = {
  name: 'SSH 远端',
  authKind: 'sshConfig',
  sshConfigHost: '',
  host: '',
  port: '22',
  user: '',
  privateKeyPath: '',
  remoteWorkspaceRoot: '/tmp/waw-remote-ws',
}

let discoverCache: SshDiscoverResult | null = null
let discoverPromise: Promise<SshDiscoverResult> | null = null
let hydratePromise: Promise<void> | null = null
let persistTimer: ReturnType<typeof setTimeout> | null = null
let profile: SshRemoteProfile = readLocalProfile()
let passphrase = readLocalPassphrase()
let remoteHasPassphrase = false

function emit() {
  for (const fn of listeners) fn()
}

function readLocalProfile(): SshRemoteProfile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY)
    if (!raw) return { ...DEFAULT_SSH_PROFILE }
    const parsed = JSON.parse(raw) as Partial<SshRemoteProfile> & { rememberPassphrase?: boolean }
    const { rememberPassphrase: _drop, ...rest } = parsed
    return { ...DEFAULT_SSH_PROFILE, ...rest }
  } catch {
    return { ...DEFAULT_SSH_PROFILE }
  }
}

function readLocalPassphrase(): string {
  try {
    // Older builds stored the unlock secret in localStorage (plaintext, on
    // disk, forever). Move it into this window's sessionStorage and delete the
    // persistent copy.
    const legacy = localStorage.getItem(PASS_KEY)
    if (legacy) {
      sessionStorage.setItem(PASS_KEY, legacy)
      localStorage.removeItem(PASS_KEY)
    }
    return sessionStorage.getItem(PASS_KEY) ?? ''
  } catch {
    return ''
  }
}

/**
 * Local cache mirrors DB so UI stays snappy when host is briefly down.
 *
 * The passphrase goes to sessionStorage only: the authoritative copy is the
 * host's meta.sqlite, and a webview localStorage entry is plaintext on disk.
 */
function writeLocalCache(nextProfile: SshRemoteProfile, nextPass: string) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(nextProfile))
    localStorage.removeItem(PASS_KEY)
    if (nextPass) sessionStorage.setItem(PASS_KEY, nextPass)
    else sessionStorage.removeItem(PASS_KEY)
  } catch {
    pushNotice('storage', '本地存储写入失败：SSH 配置可能不会保留，请检查磁盘空间或隐私模式。')
  }
}

function schedulePersist() {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    void flushSshSettings()
  }, 400)
}

/** Immediate write of profile + passphrase to meta.sqlite via tui-host. */
export async function flushSshSettings(): Promise<boolean> {
  writeLocalCache(profile, passphrase)
  // Omit a blank passphrase so the host keeps whatever secret it already has.
  const ok = await persistSshSettings({
    profile: { ...profile },
    ...(passphrase.trim() ? { passphrase } : {}),
  })
  return ok
}

export function getSshRemoteProfile(): SshRemoteProfile {
  return profile
}

export function getSshPassphrase(): string {
  return passphrase
}

export function getSshDiscoverCache(): SshDiscoverResult | null {
  return discoverCache
}

export function subscribeSshRemote(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function patchSshRemoteProfile(patch: Partial<SshRemoteProfile>): SshRemoteProfile {
  profile = { ...profile, ...patch }
  writeLocalCache(profile, passphrase)
  schedulePersist()
  emit()
  return profile
}

export function setSshPassphrase(value: string): void {
  passphrase = value
  if (value.trim()) remoteHasPassphrase = true
  writeLocalCache(profile, passphrase)
  // Unlock bridge immediately; DB write is debounced with profile.
  void syncSshPassphrase(value)
  schedulePersist()
  emit()
}

export function hasStoredSshPassphrase(): boolean {
  return remoteHasPassphrase
}

/** Pull durable settings from meta.sqlite (source of truth once host is up). */
export function ensureSshHydrated(): Promise<void> {
  if (hydratePromise) return hydratePromise
  hydratePromise = (async () => {
    const remote = await fetchSshSettings()
    if (!remote) return
    if (remote.profile && typeof remote.profile === 'object') {
      const { rememberPassphrase: _drop, ...rest } = remote.profile as Partial<SshRemoteProfile> & {
        rememberPassphrase?: boolean
      }
      profile = { ...DEFAULT_SSH_PROFILE, ...rest }
    }
    // The host no longer returns the secret; only whether one is stored. Keep
    // this session's local value (if any) and never blank it from the host.
    remoteHasPassphrase = remote.hasPassphrase
    writeLocalCache(profile, passphrase)
    if (passphrase) void syncSshPassphrase(passphrase)
    emit()
  })()
    .catch(() => undefined)
    .finally(() => {
      /* allow refresh after host reconnect */
    })
  return hydratePromise
}

/** 桌面启动时拉取 ~/.ssh/config 与私钥；可重复调用，合并中的请求只跑一次。 */
export function ensureSshDiscover(force = false): Promise<SshDiscoverResult> {
  if (!force && discoverCache) return Promise.resolve(discoverCache)
  if (!force && discoverPromise) return discoverPromise
  discoverPromise = (async () => {
    await ensureSshHydrated()
    if (passphrase) void syncSshPassphrase(passphrase)
    const result = await discoverSsh()
    discoverCache = result
    discoverPromise = null
    seedProfileFromDiscover(result)
    emit()
    return result
  })().catch((err) => {
    discoverPromise = null
    const message = err instanceof Error ? err.message : String(err)
    const fallback: SshDiscoverResult = {
      sshDir: '',
      hosts: [],
      keys: [],
      warnings: [`SSH 发现失败：${message}`],
    }
    discoverCache = fallback
    emit()
    return fallback
  })
  return discoverPromise
}

function seedProfileFromDiscover(result: SshDiscoverResult) {
  const next = { ...profile }
  let changed = false
  if (!next.sshConfigHost && result.hosts[0]) {
    applyHostToProfile(next, result.hosts[0])
    changed = true
  }
  if (!next.privateKeyPath) {
    const fromHost = next.sshConfigHost
      ? result.hosts.find((h) => h.alias === next.sshConfigHost)?.identityFile
      : null
    const keyPath = fromHost || result.keys[0]?.path || ''
    if (keyPath) {
      next.privateKeyPath = keyPath
      changed = true
    }
  }
  if (changed) {
    profile = next
    writeLocalCache(profile, passphrase)
    schedulePersist()
  }
}

export function applyHostToProfile(target: SshRemoteProfile, host: SshConfigHost): void {
  target.sshConfigHost = host.alias
  if (host.hostName) target.host = host.hostName
  if (host.user) target.user = host.user
  if (host.port) target.port = String(host.port)
  if (host.identityFile) target.privateKeyPath = host.identityFile
}

export function useSshRemote(): {
  profile: SshRemoteProfile
  passphrase: string
  hasPassphrase: boolean
  discover: SshDiscoverResult | null
  patch: (patch: Partial<SshRemoteProfile>) => void
  setPassphrase: (value: string) => void
  refresh: () => Promise<SshDiscoverResult>
} {
  const [snap, setSnap] = useState({
    profile,
    passphrase,
    hasPassphrase: remoteHasPassphrase,
    discover: discoverCache,
  })
  useEffect(() => {
    void ensureSshDiscover()
    return subscribeSshRemote(() =>
      setSnap({
        profile: getSshRemoteProfile(),
        passphrase: getSshPassphrase(),
        hasPassphrase: hasStoredSshPassphrase(),
        discover: getSshDiscoverCache(),
      }),
    )
  }, [])
  return {
    profile: snap.profile,
    passphrase: snap.passphrase,
    hasPassphrase: snap.hasPassphrase,
    discover: snap.discover,
    patch: patchSshRemoteProfile,
    setPassphrase: setSshPassphrase,
    refresh: () => {
      hydratePromise = null
      return ensureSshDiscover(true)
    },
  }
}

export type { SshConfigHost, SshPrivateKey, SshDiscoverResult }

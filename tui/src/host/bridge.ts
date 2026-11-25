// remote-bridge 动态加载：desktop 插件目录下的 .mjs，不存在时按需失败。
import { pathToFileURL } from 'node:url'
import { getSshProfile } from '../local/meta-db.js'
import { desktopPluginDirs, desktopPluginFile, type PluginPathOptions } from './desktop-plugins.js'

/** Health of one remote workspace's agent, as the bridge observed it. */
export type RemoteAgentHealth = { state: 'ok' | 'error'; error?: string; at: number }

/** A health value plus the workspace it belongs to (what the bridge emits). */
export type RemoteAgentHealthEvent = RemoteAgentHealth & { sshHost: string; root: string }

export type RemoteBridge = {
  remoteHomeDir: (host: string) => Promise<string>
  listRemoteDirectory: (
    host: string,
    path: string,
  ) => Promise<Array<{ name: string; path: string; isDir: boolean }>>
  /** Mounted drives (Windows only) so the browser can offer them as top levels. */
  remoteDrives?: (host: string) => Promise<Array<{ name: string; path: string }>>
  warmRemoteAgent?: (target: { sshHost: string; root: string }) => void
  setSshPassphrase?: (value: string) => void
  /**
   * Open (or reuse) the agent and report health. Never throws; optional so a
   * bridge from an older checkout still satisfies this type.
   */
  probeRemoteAgent?: (
    target: { sshHost: string; root: string },
    opts?: { timeoutMs?: number },
  ) => Promise<RemoteAgentHealthEvent>
  /** Every workspace this process has observed, for a cold UI. */
  remoteAgentStatuses?: () => RemoteAgentHealthEvent[]
  /** Health changes, pushed rather than polled — including an agent exiting. */
  onRemoteAgentState?: (cb: (event: RemoteAgentHealthEvent) => void) => () => void
}

let remoteBridgePromise: Promise<RemoteBridge> | null = null

/** Absolute path of `remote-bridge.mjs`, or null when neither install has it. */
export function remoteBridgePath(opts: PluginPathOptions = {}): string | null {
  return desktopPluginFile('remote-bridge.mjs', opts)
}

/** Why the bridge could not load, naming every directory that was searched. */
export function remoteBridgeMissingMessage(opts: PluginPathOptions = {}): string {
  return `remote-bridge missing; looked in: ${desktopPluginDirs(opts).join(', ')}`
}

export function loadRemoteBridge(): Promise<RemoteBridge> {
  if (!remoteBridgePromise) {
    const bridge = remoteBridgePath()
    if (!bridge) {
      remoteBridgePromise = Promise.reject(new Error(remoteBridgeMissingMessage()))
    } else {
      remoteBridgePromise = import(pathToFileURL(bridge).href) as Promise<RemoteBridge>
    }
  }
  return remoteBridgePromise
}

export async function hydrateBridgePassphrase(configDir: string): Promise<void> {
  try {
    const row = getSshProfile(configDir)
    if (!row?.passphrase) return
    const bridge = await loadRemoteBridge()
    bridge.setSshPassphrase?.(row.passphrase)
  } catch {
    /* bridge optional at boot */
  }
}

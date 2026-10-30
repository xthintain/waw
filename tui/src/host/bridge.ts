// remote-bridge 动态加载：desktop 插件目录下的 .mjs，不存在时按需失败。
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getSshProfile } from '../local/meta-db.js'

export type RemoteBridge = {
  remoteHomeDir: (host: string) => Promise<string>
  listRemoteDirectory: (
    host: string,
    path: string,
  ) => Promise<Array<{ name: string; path: string; isDir: boolean }>>
  warmRemoteAgent?: (target: { sshHost: string; root: string }) => void
  setSshPassphrase?: (value: string) => void
}

let remoteBridgePromise: Promise<RemoteBridge> | null = null

export function loadRemoteBridge(): Promise<RemoteBridge> {
  if (!remoteBridgePromise) {
    const here = dirname(fileURLToPath(import.meta.url))
    const bridge = resolve(here, '../../../desktop/agent-desktop/src/plugins/remote-bridge.mjs')
    if (!existsSync(bridge)) {
      remoteBridgePromise = Promise.reject(new Error(`remote-bridge missing: ${bridge}`))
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

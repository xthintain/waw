/**
 * Headless TUI kernel session for desktop (and other non-Ink hosts).
 * Wraps `kernelFeed` + core module bootstrap — same stack as `app.tsx`, without UI.
 */
import { join } from 'node:path'
import { bootstrap } from '../core/bootstrap.js'
import { loadCoreManager } from '../core/manager-loader.js'
import { resolveConfigDir, loadConfig, type AppConfig } from '../config/index.js'
import { kernelFeed, type Feed } from '../feed/feed.js'
import type { AgentEvent } from '../feed/events.js'

export type HostSession = {
  feed: Feed
  ready: Promise<void>
  subscribe(cb: (e: AgentEvent) => void): () => void
  dispose(): Promise<void>
}

export function createHostSession(config?: AppConfig): HostSession {
  const cfg = config ?? loadConfig()
  // agent-desktop / http-host always uses the full desktop-native tool surface
  const feed = kernelFeed(cfg, { mode: 'desktop' })
  const ready = (async () => {
    const dir = join(resolveConfigDir(), 'plugins')
    const boot = await bootstrap({
      loadManager: () => loadCoreManager(dir),
      registerFallback: (r) => feed.registerBuiltinModules?.(r),
    })
    feed.adoptModules?.(boot.registry, {
      via: boot.via,
      reason: boot.reason,
      groups: boot.groups,
    })
  })()

  return {
    feed,
    ready,
    subscribe(cb) {
      return feed.subscribe(cb)
    },
    async dispose() {
      await feed.dispose?.()
      feed.cancel()
    },
  }
}

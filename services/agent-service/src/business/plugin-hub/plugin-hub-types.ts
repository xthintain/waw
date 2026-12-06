import type {
  InstallPluginRefRequest,
  InstallPluginRequest,
  PluginHubConfig,
  PluginHubEntry,
  PluginHubStatus,
  PluginKind,
} from '@waw/shared-types'
import type { McpConnection, McpServerConfig } from '../mcp/mcp-client'
import type { ToolRegistry } from '../tools/surface/tool-registry'
import type { PluginSlotState } from './plugin-load-slots'
import type { PluginHubStore, StoredPluginHubEntry } from './plugin-hub-store'

export interface PluginHubRuntimeState {
  status: PluginHubStatus
  statusMessage?: string
  connection?: McpConnection
  lastUsedAt?: number
  inFlight?: number
}

export interface PluginDiscoveryHit {
  source: 'installed' | 'npm' | 'github' | 'clawhub'
  id?: string
  name: string
  kind?: PluginKind
  description?: string
  packageRef?: string
  /** npm 包名 / GitHub owner/repo / ClawHub owner/slug */
  installRef?: string
  repoUrl?: string
  /** 条目页（ClawHub） */
  url?: string
  stars?: number
  version?: string
  loaded?: boolean
  useCount?: number
  score?: number
}

/** Narrow host contract passed to plugin-hub helper modules (breaks helper -> service cycles). */
export interface PluginHubHost {
  readonly store: PluginHubStore
  readonly runtime: Map<string, PluginHubRuntimeState>
  slots: PluginSlotState
  refreshTimer: ReturnType<typeof setInterval> | null
  loadRetryTimer: ReturnType<typeof setInterval> | null
  readonly envConfigs: Map<string, McpServerConfig>
  readonly envToolIndex: Map<string, Array<{ name: string; description?: string }>>
  readonly registry: ToolRegistry
  list(): PluginHubEntry[]
  isLoaded(id: string): boolean
  isProcessLive(id: string): boolean
  getUseCount(id: string): number
  loadPlugin(id: string): Promise<{ entry: PluginHubEntry; evicted?: string }>
  install(body: InstallPluginRequest): Promise<PluginHubEntry>
  installFromRef(body: InstallPluginRefRequest): Promise<PluginHubEntry>
  remove(id: string): Promise<void>
  reloadEntry(stored: StoredPluginHubEntry, start: boolean): Promise<void>
  refreshNonMcpMeta(stored: StoredPluginHubEntry): StoredPluginHubEntry | undefined
  activatePlugin(id: string): Promise<void>
  deactivatePlugin(id: string): Promise<void>
  withLifecycleLock<T>(fn: () => Promise<T>): Promise<T>
  persistSlots(): void
  buildBuiltinEntry(): PluginHubEntry
  toHubEntry(stored: StoredPluginHubEntry): PluginHubEntry
  envOnlyEntry(id: string, name: string, rt: PluginHubRuntimeState): PluginHubEntry
  connectEnvMcp(id: string, cfg: McpServerConfig): Promise<void>
  disconnectMcp(id: string): Promise<void>
  assertConfig(kind: PluginKind, config: PluginHubConfig): void
}

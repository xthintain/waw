// 官方 MCP Registry 搜索（registry.modelcontextprotocol.io，免鉴权只读）。
// 只取 version=latest；有 npm package 的条目可直接走现有 npm 安装通道，
// 只有 remote 传输的条目先展示（当前 MCP client 仅支持 stdio）。
import type { MarketSearchHit } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'
import { cached } from './search-cache'

const log = layerLogger('mcp-registry-search', 'plugin', 'basic')

const DEFAULT_BASE = 'https://registry.modelcontextprotocol.io'
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 30
const API_VERSION = 'v0.1'

interface RegistryPackage {
  registryType?: string
  identifier?: string
  version?: string
  runtimeHint?: string
  transport?: { type?: string }
}

interface RegistryRemote {
  type?: string
  url?: string
}

interface RegistryServerEntry {
  server?: {
    name?: string
    description?: string
    version?: string
    repository?: { url?: string }
    packages?: RegistryPackage[]
    remotes?: RegistryRemote[]
  }
}

interface RegistryResponse {
  servers?: RegistryServerEntry[]
}

export interface McpRegistrySearchOptions {
  limit?: number
  baseUrl?: string
}

export async function searchMcpRegistry(
  q: string,
  opts: McpRegistrySearchOptions = {},
): Promise<MarketSearchHit[]> {
  const query = q.trim()
  if (query.length < 3) return []
  const limit = clampLimit(opts.limit)

  return cached(`mcp-registry:${query}:${limit}`, async () => {
    const base = opts.baseUrl ?? process.env.MCP_REGISTRY_URL ?? DEFAULT_BASE
    const params = new URLSearchParams({
      search: query,
      limit: String(limit),
      version: 'latest',
    })
    const res = await fetch(`${base}/${API_VERSION}/servers?${params.toString()}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) throw new Error(`mcp registry search failed: ${res.status} ${res.statusText}`)
    const data = (await res.json()) as RegistryResponse
    const hits = (data.servers ?? [])
      .map((entry) => toHit(entry))
      .filter((hit): hit is MarketSearchHit => hit !== null)
    log.debug({ q: query, count: hits.length, event: 'mcp_registry_search.done' }, 'registry done')
    return hits
  })
}

function toHit(entry: RegistryServerEntry): MarketSearchHit | null {
  const server = entry.server
  const name = server?.name?.trim()
  if (!server || !name) return null

  const npm = (server.packages ?? []).find((pkg) => pkg.registryType === 'npm' && pkg.identifier)
  const remote = (server.remotes ?? [])[0]
  const transport = npm?.transport?.type ?? remote?.type ?? 'stdio'
  const repoUrl = server.repository?.url

  return {
    source: 'mcp-registry',
    // 有 npm 包时 installRef 就是 npm 包名；纯 remote 条目暂不可安装，前缀标记。
    installRef: npm?.identifier ? npm.identifier : `remote:${name}`,
    name,
    description: server.description,
    version: server.version ?? npm?.version,
    kind: 'mcp',
    url:
      repoUrl ??
      `https://registry.modelcontextprotocol.io/${API_VERSION}/servers/${encodeURIComponent(name)}`,
    repoUrl,
    updatedAt: undefined,
    meta: {
      transport,
      installable: Boolean(npm?.identifier),
      ...(npm?.runtimeHint ? { runtimeHint: npm.runtimeHint } : {}),
      ...(remote?.url ? { remoteUrl: remote.url } : {}),
    },
  }
}

function clampLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit)) return DEFAULT_LIMIT
  return Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT)
}

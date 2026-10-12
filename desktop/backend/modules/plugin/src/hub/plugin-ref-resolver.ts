// plugin-ref-resolver：npm 包名 → 待本地安装的 MCP 元数据（不再默认 npx -y）。
import type { McpHubConfig, ResolvePluginRefResult } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('plugin-ref-resolver', 'plugin', 'basic')

/** 本地安装前的占位 command；assertConfig / UI 可识别 */
export const LOCAL_INSTALL_PENDING_COMMAND = '(local-install)'

const GITHUB_LIKE_RE = /^(github:|git\+|git@github\.com|https?:\/\/(?:www\.)?github\.com\/)/i

export function resolvePluginRef(ref: string, version?: string): ResolvePluginRefResult {
  const trimmed = ref.trim()
  if (!trimmed) {
    throw new Error('ref is required')
  }
  if (GITHUB_LIKE_RE.test(trimmed)) {
    throw new Error('GitHub 安装已不支持，请使用 npm 包名（如 browser-use-mcp、@scope/pkg）')
  }
  const result = resolveNpmRef(trimmed, version)
  log.debug({ ref: result.packageName, event: 'plugin_ref.resolved' }, 'plugin ref resolved')
  return result
}

function resolveNpmRef(ref: string, version?: string): ResolvePluginRefResult {
  const parsed = parseNpmPackageRef(ref, version)
  const suggestedName = slugify(parsed.pkgName.replace(/^@/, '').replace('/', '-'))
  const installSpec = parsed.ver ? `${parsed.pkgName}@${parsed.ver}` : parsed.pkgName

  return {
    source: 'npm',
    ref: parsed.pkgRef,
    packageName: parsed.pkgName,
    version: parsed.ver,
    suggestedName,
    installSpec,
    mcpConfig: buildPendingNpmMcpConfig(parsed.pkgName, parsed.ver),
  }
}

function parseNpmPackageRef(
  ref: string,
  version?: string,
): { pkgName: string; pkgRef: string; ver?: string } {
  const scoped = ref.match(/^(@[^/]+\/[^@]+)(?:@(.+))?$/)
  if (scoped) {
    const pkgName = scoped[1]!
    const ver = version ?? scoped[2]
    return { pkgName, pkgRef: ref, ver }
  }
  const plain = ref.match(/^([^@/]+)(?:@(.+))?$/)
  if (!plain) {
    throw new Error(`invalid npm ref: ${ref}`)
  }
  const pkgName = plain[1]!
  const ver = version ?? plain[2]
  return { pkgName, pkgRef: ref, ver }
}

function buildPendingNpmMcpConfig(packageName: string, version: string | undefined): McpHubConfig {
  return {
    command: LOCAL_INSTALL_PENDING_COMMAND,
    args: [],
    env: {},
    installSource: 'npm',
    packageRef: packageName,
    version,
  }
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'plugin'
  )
}

export function mergeMcpEnv(base: McpHubConfig, env?: Record<string, string>): McpHubConfig {
  if (!env || Object.keys(env).length === 0) return base
  return { ...base, env: { ...(base.env ?? {}), ...env } }
}

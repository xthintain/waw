/**
 * Deep repository inspector for both UI preview drawers and the model's
 * `github::inspect` tool.
 *
 * Fetches repo metadata, recursive tree (capped), README excerpt, and key
 * config snippets (`package.json`, `mcp.json`, `SKILL.md` paths, `.plugin.mjs`)
 * so the user or LLM can decide and install in one step.
 */
import { buildGithubHeaders, resolveGithubToken } from './credentials.js'
import { classifyCandidate, type RawRepoCandidate } from './fuzzy-ranker.js'
import { extractDirectRepo } from './query-planner.js'
import type { DetectedMcpConfig, InstallSuggestion, RepoInspectResult } from './types.js'

const README_MAX_CHARS = 3_200
const RAW_FILE_MAX_CHARS = 12_000
const TIMEOUT_MS = 8_000

function apiBase(): string {
  return (process.env.GITHUB_API_BASE?.trim() || 'https://api.github.com').replace(/\/+$/, '')
}

interface GithubApiRepo {
  full_name?: string
  name?: string
  owner?: { login?: string }
  html_url?: string
  description?: string | null
  topics?: string[]
  stargazers_count?: number
  forks_count?: number
  language?: string | null
  license?: { spdx_id?: string | null } | null
  updated_at?: string
  pushed_at?: string
  default_branch?: string
  archived?: boolean
}

interface TreeResponse {
  tree?: Array<{ path?: string; type?: string }>
}

interface ContentResponse {
  content?: string
  encoding?: string
}

async function fetchJson<T>(
  path: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; status: number; data?: T }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetchImpl(`${apiBase()}${path}`, {
      headers: buildGithubHeaders(token),
      signal: controller.signal,
    })
    if (!res.ok) return { ok: false, status: res.status }
    return { ok: true, status: res.status, data: (await res.json()) as T }
  } catch {
    return { ok: false, status: 0 }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchRawFile(
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  // Prefer GitHub contents API when token is set (supports private repos + avoids raw cache lag);
  // fall back to raw.githubusercontent.com for anonymous mode to save core API quota.
  if (token) {
    const encoded = filePath.split('/').map(encodeURIComponent).join('/')
    const res = await fetchJson<ContentResponse>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encoded}?ref=${encodeURIComponent(branch)}`,
      token,
      fetchImpl,
    )
    if (res.ok && res.data?.content && res.data.encoding === 'base64') {
      const decoded = Buffer.from(res.data.content.replace(/\s+/g, ''), 'base64').toString('utf8')
      return decoded.slice(0, RAW_FILE_MAX_CHARS)
    }
  }
  const encoded = filePath.split('/').map(encodeURIComponent).join('/')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6_000)
  try {
    const res = await fetchImpl(
      `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encoded}`,
      { headers: { 'user-agent': 'waw-github-discover/1' }, signal: controller.signal },
    )
    if (!res.ok) return undefined
    const text = await res.text()
    return text.slice(0, RAW_FILE_MAX_CHARS)
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

/** Strip badge noise & compact blank lines for concise README previews. */
export function cleanReadmeExcerpt(
  raw: string,
  maxChars = README_MAX_CHARS,
): {
  excerpt: string
  truncated: boolean
} {
  const cleaned = raw
    // Strip markdown badge lines [![...](...)](...)
    .replace(/^\s*\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)\s*$/gm, '')
    // Strip standalone HTML image/div alignment wrappers
    .replace(/<p[^>]*>\s*(?:<a[^>]*>)?<img[^>]*>(?:<\/a>)?\s*<\/p>/gi, '')
    .replace(/<\/?(?:div|p|center|picture|source)[^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  if (cleaned.length <= maxChars) return { excerpt: cleaned, truncated: false }
  return { excerpt: `${cleaned.slice(0, maxChars)}\n…（已截断）`, truncated: true }
}

/** Extract `npx -y <pkg>` / `uvx <pkg>` / `mcpServers` hints from README text. */
export function extractMcpHintsFromReadme(readme: string): DetectedMcpConfig[] {
  const found: DetectedMcpConfig[] = []
  const seen = new Set<string>()

  const npxMatches = readme.matchAll(/npx\s+(?:-y\s+)?([@a-zA-Z0-9._/-]+(?:@[a-zA-Z0-9._-]+)?)/g)
  for (const m of npxMatches) {
    const pkg = m[1]?.trim()
    if (!pkg || pkg.startsWith('-') || pkg.length < 3 || seen.has(`npx:${pkg}`)) continue
    seen.add(`npx:${pkg}`)
    found.push({
      file: 'README.md',
      packageName: pkg,
      command: 'npx',
      args: ['-y', pkg],
      transport: 'stdio',
      rawSnippet: m[0],
    })
    if (found.length >= 3) break
  }

  const uvxMatches = readme.matchAll(/uvx\s+([a-zA-Z0-9._-]+(?:\[[^\]]+\])?)/g)
  for (const m of uvxMatches) {
    const pkg = m[1]?.trim()
    if (!pkg || pkg.startsWith('-') || seen.has(`uvx:${pkg}`)) continue
    seen.add(`uvx:${pkg}`)
    found.push({
      file: 'README.md',
      packageName: pkg,
      command: 'uvx',
      args: [pkg],
      transport: 'stdio',
      rawSnippet: m[0],
    })
    if (found.length >= 4) break
  }

  return found
}

function parsePackageJsonMcp(raw: string, file: string): DetectedMcpConfig | null {
  try {
    const pkg = JSON.parse(raw) as {
      name?: string
      bin?: string | Record<string, string>
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    const name = typeof pkg.name === 'string' ? pkg.name.trim() : ''
    const hasMcpDep =
      Boolean(pkg.dependencies?.['@modelcontextprotocol/sdk']) ||
      Boolean(pkg.devDependencies?.['@modelcontextprotocol/sdk']) ||
      Boolean(pkg.dependencies?.['fastmcp'])
    if (name && (pkg.bin || hasMcpDep)) {
      return {
        file,
        packageName: name,
        command: 'npx',
        args: ['-y', name],
        transport: 'stdio',
      }
    }
  } catch {
    // Malformed package.json is ignored gracefully.
  }
  return null
}

function safeServerId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/^@[^/]+\//, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'mcp-server'
}

export async function inspectGithubRepo(
  input: { repo: string; subdir?: string; includeReadme?: boolean; configDir?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<RepoInspectResult> {
  const direct = extractDirectRepo(input.repo)
  if (!direct) {
    throw new Error(`无效的仓库标识：${input.repo}（应为 owner/repo 或 GitHub URL）`)
  }
  const [owner, repo] = direct.split('/') as [string, string]
  const resolved = await resolveGithubToken(input.configDir)
  const token = resolved.token

  const metaRes = await fetchJson<GithubApiRepo>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    token,
    fetchImpl,
  )
  if (!metaRes.ok || !metaRes.data) {
    throw new Error(
      metaRes.status === 404
        ? `仓库不存在或无权限访问：${direct}`
        : `读取仓库元数据失败（HTTP ${metaRes.status}）`,
    )
  }

  const meta = metaRes.data
  const branch = meta.default_branch?.trim() || 'main'

  const [treeRes, readmeRaw, pkgRaw] = await Promise.all([
    fetchJson<TreeResponse>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
      token,
      fetchImpl,
    ),
    input.includeReadme === false
      ? Promise.resolve(undefined)
      : fetchRawFile(owner, repo, branch, 'README.md', token, fetchImpl).then(
          (r) => r ?? fetchRawFile(owner, repo, branch, 'readme.md', token, fetchImpl),
        ),
    fetchRawFile(owner, repo, branch, 'package.json', token, fetchImpl),
  ])

  const blobs = (treeRes.data?.tree ?? [])
    .filter((entry) => entry.type === 'blob' && typeof entry.path === 'string')
    .map((entry) => entry.path!)

  const rootFiles = blobs.filter((p) => !p.includes('/')).slice(0, 24)
  const skillPaths = blobs.filter((p) => /(?:^|\/)SKILL\.md$/i.test(p)).slice(0, 30)
  const pluginFiles = blobs
    .filter((p) => /\.plugin\.mjs$|(?:^|\/)plugin\.json$/i.test(p))
    .slice(0, 12)

  const mcpConfigs: DetectedMcpConfig[] = []
  if (pkgRaw) {
    const parsedPkg = parsePackageJsonMcp(pkgRaw, 'package.json')
    if (parsedPkg) mcpConfigs.push(parsedPkg)
  }
  if (readmeRaw) {
    for (const hint of extractMcpHintsFromReadme(readmeRaw)) {
      if (
        !mcpConfigs.some((c) => c.command === hint.command && c.packageName === hint.packageName)
      ) {
        mcpConfigs.push(hint)
      }
    }
  }

  const rawCand: RawRepoCandidate = {
    fullName: meta.full_name || direct,
    owner: meta.owner?.login || owner,
    repo: meta.name || repo,
    url: meta.html_url || `https://github.com/${direct}`,
    description: meta.description?.trim() || '',
    topics: Array.isArray(meta.topics) ? meta.topics : [],
    stars: meta.stargazers_count ?? 0,
    forks: meta.forks_count ?? 0,
    language: meta.language?.trim() || '',
    license:
      meta.license?.spdx_id && meta.license.spdx_id !== 'NOASSERTION' ? meta.license.spdx_id : '',
    updatedAt: meta.pushed_at || meta.updated_at || '',
    defaultBranch: branch,
    archived: Boolean(meta.archived),
    laneHits: [],
    codePaths: [...skillPaths, ...pluginFiles],
  }

  const classified = classifyCandidate(rawCand)
  const readmeInfo = readmeRaw ? cleanReadmeExcerpt(readmeRaw) : { excerpt: '', truncated: false }

  const installSuggestions: InstallSuggestion[] = []
  if (skillPaths.length > 0) {
    const requestedSubdir = input.subdir?.trim().replace(/^\/+|\/+$/g, '')
    const picked = requestedSubdir
      ? (skillPaths.find((p) => p.startsWith(`${requestedSubdir}/`)) ?? skillPaths[0]!)
      : skillPaths[0]!
    const subdir = picked.replace(/(?:^|\/)SKILL\.md$/i, '').replace(/^\/+|\/+$/g, '')
    installSuggestions.push({
      kind: 'skill',
      label: subdir ? `安装技能书 (${subdir})` : '安装技能书',
      ref: rawCand.fullName,
      ...(subdir ? { subdir } : {}),
    })
  }

  for (const mcp of mcpConfigs.slice(0, 2)) {
    if (mcp.command && mcp.args) {
      installSuggestions.push({
        kind: 'mcp-stdio',
        label: `添加 MCP (${mcp.command} ${mcp.args.join(' ')})`,
        id: safeServerId(mcp.packageName || repo),
        command: mcp.command,
        args: mcp.args,
      })
    }
  }

  if (pluginFiles.length > 0) {
    installSuggestions.push({
      kind: 'plugin',
      label: `代码插件 (${pluginFiles[0]})`,
      ref: rawCand.fullName,
    })
  }

  if (installSuggestions.length === 0) {
    installSuggestions.push({
      kind: 'clone',
      label: `克隆仓库 ${rawCand.fullName}`,
      ref: rawCand.fullName,
      url: rawCand.url,
    })
  }

  return {
    fullName: rawCand.fullName,
    url: rawCand.url,
    description: rawCand.description,
    stars: rawCand.stars,
    forks: rawCand.forks,
    language: rawCand.language,
    license: rawCand.license,
    defaultBranch: rawCand.defaultBranch,
    updatedAt: rawCand.updatedAt,
    topics: rawCand.topics,
    kind: classified.kind,
    readmeExcerpt: readmeInfo.excerpt,
    readmeTruncated: readmeInfo.truncated,
    skillPaths,
    pluginFiles,
    mcpConfigs,
    installSuggestions,
    rootFiles,
  }
}

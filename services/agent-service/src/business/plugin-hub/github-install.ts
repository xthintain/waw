// GitHub 安装通道：预览（仓库树/README/SKILL.md 候选）→ tarball 下载解包 →
// 子目录裁剪 → classify-package → 登记为 skill/plugin 书。
// 纯 MCP server 仓库不在此构建启动命令（引导走 npm 通道），也不执行仓库内任何脚本。
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import * as tar from 'tar'
import type {
  GithubRepoPreview,
  GithubSkillCandidate,
  InstallGithubRequest,
  PluginHubEntry,
  ResolveGithubRefRequest,
  ResolveGithubRefResult,
  SkillHubConfig,
} from '@waw/shared-types'
import { githubJson } from './github-api'
import { parseGithubRef } from './github-ref-resolver'
import { classifyPackage } from './classify-package'
import { readPluginManifest } from './plugin-hub-manifest'
import { parseSkillFrontmatterText, readSkillFrontmatter } from './skill-meta'
import { getPluginInstallRoot, installPathFor } from './plugin-local-install'
import { emitPluginsUpdated } from './plugin-event-bus'
import { inspectStoredPlugin } from './plugin-runtime-lifecycle'
import { log } from './plugin-hub-log'
import type { PluginHubHost as PluginHubService } from './plugin-hub-types'
import type { StoredPluginHubEntry } from './plugin-hub-store'

const RAW_BASE = 'https://raw.githubusercontent.com'
const README_MAX_CHARS = 16_000
const TARBALL_MAX_BYTES = Number(process.env.GITHUB_TARBALL_MAX_MB ?? 200) * 1024 * 1024
const TARBALL_TIMEOUT_MS = Number(process.env.GITHUB_TARBALL_TIMEOUT_MS ?? 120_000)

interface RepoMeta {
  full_name?: string
  description?: string | null
  default_branch?: string
  stargazers_count?: number
  pushed_at?: string
  language?: string | null
  license?: { spdx_id?: string | null } | null
  topics?: string[]
}

interface TreeEntry {
  path?: string
  type?: string
}

interface TreeResponse {
  tree?: TreeEntry[]
}

/** 安装前预览：仓库元数据 + 树里的 SKILL.md 候选 + 目录列表 + README。 */
export async function resolveGithub(
  body: ResolveGithubRefRequest,
): Promise<ResolveGithubRefResult> {
  const parsed = parseGithubRef(body.ref, { version: body.version, subdir: body.subdir })
  const base = `/repos/${parsed.owner}/${parsed.repo}`
  const meta = await githubJson<RepoMeta>(base)
  const ref = parsed.ref ?? meta.default_branch ?? 'main'
  const tree = await githubJson<TreeResponse>(
    `${base}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
  )
  const entries = (tree.tree ?? []).filter((entry) => entry.path && entry.type)
  const skillPaths = entries
    .filter((entry) => entry.type === 'blob' && entry.path!.endsWith('SKILL.md'))
    .map((entry) => entry.path!)
    .slice(0, 50)

  const skillCandidates = await readCandidates(parsed.owner, parsed.repo, ref, skillPaths)
  const subdirs = collectSubdirs(entries, skillPaths)
  const readme = await readReadme(parsed.owner, parsed.repo, ref)

  const preview: GithubRepoPreview = {
    fullName: meta.full_name ?? `${parsed.owner}/${parsed.repo}`,
    description: meta.description ?? undefined,
    defaultBranch: meta.default_branch ?? ref,
    stars: meta.stargazers_count ?? 0,
    pushedAt: meta.pushed_at,
    language: meta.language ?? undefined,
    license: meta.license?.spdx_id ?? undefined,
    topics: meta.topics,
    readme,
    skillCandidates,
    subdirs,
  }
  return {
    owner: parsed.owner,
    repo: parsed.repo,
    ref: parsed.ref,
    subdir: parsed.subdir,
    installRef: parsed.installRef,
    preview,
  }
}

/** tarball 安装：只接受 skill / plugin 书；纯 MCP 仓库引导走 npm。 */
export async function installGithub(
  svc: PluginHubService,
  body: InstallGithubRequest,
): Promise<PluginHubEntry> {
  const parsed = parseGithubRef(body.ref, { version: body.version, subdir: body.subdir })
  const id = randomUUID()
  const incoming = join(getPluginInstallRoot(), '.incoming', id)
  mkdirSync(incoming, { recursive: true })

  try {
    const meta = await githubJson<RepoMeta>(`/repos/${parsed.owner}/${parsed.repo}`)
    const ref = parsed.ref ?? meta.default_branch ?? 'main'
    await downloadTarball(parsed.owner, parsed.repo, ref, incoming)

    const extractedRoot = singleDir(incoming)
    const bookDir = parsed.subdir ? join(extractedRoot, parsed.subdir) : extractedRoot
    if (!existsSync(bookDir) || !statSync(bookDir).isDirectory()) {
      throw new Error(`subdir not found in repository: ${parsed.subdir}`)
    }

    const classified = classifyPackage(bookDir)
    if (classified.kind === 'mcp') {
      throw new Error(
        '该仓库是 MCP server（需要构建与启动命令），GitHub 通道不执行仓库内构建；请改用 npm 包名安装',
      )
    }

    const manifest = readPluginManifest(bookDir)
    // skill 书的展示名优先取 SKILL.md frontmatter，其次 manifest / 目录名。
    const skillMeta =
      classified.kind === 'skill' ? readSkillFrontmatter(join(bookDir, 'SKILL.md')) : undefined
    const name =
      body.name?.trim() || skillMeta?.name?.trim() || manifest?.name?.trim() || basename(bookDir)
    if (svc.store.findByName(name)) throw new Error(`plugin name already exists: ${name}`)

    const installPath = installPathFor(id)
    rmSync(installPath, { recursive: true, force: true })
    mkdirSync(installPath, { recursive: true })
    cpSync(bookDir, installPath, { recursive: true })

    const config: SkillHubConfig = {
      path: installPath,
      host: 'github',
      installPath,
      root: `${parsed.owner}/${parsed.repo}`,
      files: classified.skillFiles,
      source: 'github',
      githubRepo: `${parsed.owner}/${parsed.repo}`,
      githubRef: ref,
      ...(parsed.subdir ? { subdir: parsed.subdir } : {}),
    }
    const now = new Date().toISOString()
    const stored: StoredPluginHubEntry = {
      id,
      kind: classified.kind,
      name,
      description:
        body.description?.trim() ||
        skillMeta?.description?.trim() ||
        manifest?.description?.trim() ||
        `GitHub 安装：${parsed.installRef}`,
      config,
      installedAt: now,
      updatedAt: now,
    }
    svc.store.upsert(stored)

    const inspected = inspectStoredPlugin(stored)
    svc.runtime.set(id, {
      status: inspected.ok ? 'installed' : 'error',
      statusMessage: inspected.message,
    })
    emitPluginsUpdated('install')
    log.info(
      {
        id,
        name,
        kind: classified.kind,
        ref: parsed.installRef,
        files: classified.skillFiles.length,
        event: 'github_install.done',
      },
      'github install done',
    )
    return svc.toHubEntry(stored)
  } finally {
    rmSync(incoming, { recursive: true, force: true })
    // 清掉空的 .incoming 容器，避免 data/plugins 里残留隐藏目录。
    const incomingRoot = join(getPluginInstallRoot(), '.incoming')
    try {
      if (readdirSync(incomingRoot).length === 0) rmSync(incomingRoot, { recursive: true })
    } catch {
      // 目录不存在或非空都无需处理
    }
  }
}

async function downloadTarball(
  owner: string,
  repo: string,
  ref: string,
  destDir: string,
): Promise<void> {
  const url = `https://codeload.github.com/${owner}/${repo}/tar.gz/${encodeURIComponent(ref)}`
  const token = process.env.GITHUB_TOKEN
  const res = await fetch(url, {
    headers: {
      'user-agent': 'waw-agent-plugin-hub',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(TARBALL_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`GitHub tarball download failed: ${res.status} ${res.statusText}`)
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > TARBALL_MAX_BYTES) {
    throw new Error(`仓库压缩包过大（${Math.round(declared / 1024 / 1024)} MB > 上限）`)
  }
  if (!res.body) throw new Error('GitHub tarball response has no body')

  let seen = 0
  const guard = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      seen += chunk.length
      if (seen > TARBALL_MAX_BYTES) {
        cb(new Error(`仓库压缩包超过上限 ${Math.round(TARBALL_MAX_BYTES / 1024 / 1024)} MB`))
        return
      }
      cb(null, chunk)
    },
  })

  await pipeline(
    Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream),
    guard,
    createGunzip(),
    tar.x({
      cwd: destDir,
      filter: (path, entry) => safeEntry(path, 'type' in entry ? entry.type : 'File'),
    }),
  )
}

/** 只接受普通文件/目录；拒绝绝对路径、`..`、符号链接与设备文件。 */
function safeEntry(path: string, type: string): boolean {
  if (type !== 'File' && type !== 'Directory') return false
  const normalized = path.replace(/\\/g, '/')
  if (normalized.startsWith('/')) return false
  return !normalized.split('/').includes('..')
}

function singleDir(dir: string): string {
  const entries = readdirSync(dir).filter((entry) => !entry.startsWith('.'))
  if (entries.length !== 1) throw new Error('unexpected tarball layout (expected one root dir)')
  return join(dir, entries[0]!)
}

async function readCandidates(
  owner: string,
  repo: string,
  ref: string,
  skillPaths: string[],
): Promise<GithubSkillCandidate[]> {
  const picked = skillPaths.slice(0, 8)
  const metas = await Promise.all(
    picked.map(async (skillMd) => {
      const text = await fetchRaw(owner, repo, ref, skillMd)
      const meta = text ? parseSkillFrontmatterText(text) : null
      const dir = skillMd.replace(/\/?SKILL\.md$/, '')
      return { dir, skillMd, name: meta?.name, description: meta?.description }
    }),
  )
  const named = new Map(metas.map((m) => [m.skillMd, m]))
  return skillPaths.map(
    (skillMd) => named.get(skillMd) ?? { dir: skillMd.replace(/\/?SKILL\.md$/, ''), skillMd },
  )
}

function collectSubdirs(
  entries: TreeEntry[],
  skillPaths: string[],
): Array<{ dir: string; hasSkills: boolean }> {
  const dirs = new Set<string>()
  for (const entry of entries) {
    if (entry.type !== 'tree' || !entry.path) continue
    const depth = entry.path.split('/').length
    if (depth <= 2) dirs.add(entry.path)
  }
  const out = [...dirs].map((dir) => ({
    dir,
    hasSkills: skillPaths.some((path) => path.startsWith(`${dir}/`)),
  }))
  return out.sort((a, b) => Number(b.hasSkills) - Number(a.hasSkills) || a.dir.localeCompare(b.dir))
}

async function readReadme(owner: string, repo: string, ref: string): Promise<string | undefined> {
  for (const file of ['README.md', 'readme.md', 'README.MD']) {
    const text = await fetchRaw(owner, repo, ref, file)
    if (text) return text.slice(0, README_MAX_CHARS)
  }
  return undefined
}

async function fetchRaw(
  owner: string,
  repo: string,
  ref: string,
  path: string,
): Promise<string | undefined> {
  try {
    const res = await fetch(
      `${RAW_BASE}/${owner}/${repo}/${encodeURIComponent(ref)}/${path
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`,
      { signal: AbortSignal.timeout(6_000) },
    )
    if (!res.ok) return undefined
    return await res.text()
  } catch {
    return undefined
  }
}

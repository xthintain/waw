// ClawHub 安装通道：预览（ZIP 文件清单 + SKILL.md 摘要 + 官方元数据）→
// 下载 /api/v1/download 的 ZIP → 安全解压 → 登记为 skill 书。
// 不执行包内任何脚本；被 ClawHub 标记 isSuspicious 的 skill 直接拒绝安装。
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import type {
  ClawhubSkillPreview,
  InstallClawhubRequest,
  PluginHubEntry,
  ResolveClawhubRefRequest,
  ResolveClawhubRefResult,
  SkillHubConfig,
} from '@waw/shared-types'
import { classifyPackage } from './classify-package'
import { parseSkillFrontmatterText } from './skill-meta'
import { getPluginInstallRoot, installPathFor } from './plugin-local-install'
import { readZip, type ZipEntry } from './zip-archive'
import { emitPluginsUpdated } from './plugin-event-bus'
import { inspectStoredPlugin } from './plugin-runtime-lifecycle'
import { log } from './plugin-hub-log'
import type { PluginHubHost as PluginHubService } from './plugin-hub-types'
import type { StoredPluginHubEntry } from './plugin-hub-store'

const DEFAULT_BASE = 'https://clawhub.ai'
const SKILL_MD_MAX_CHARS = 16_000
const ZIP_MAX_BYTES = Number(process.env.CLAWHUB_ZIP_MAX_MB ?? 20) * 1024 * 1024
const ZIP_TIMEOUT_MS = Number(process.env.CLAWHUB_TIMEOUT_MS ?? 30_000)
const META_TIMEOUT_MS = 6_000
const OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

export interface ParsedClawhubRef {
  owner: string
  slug: string
  version?: string
  installRef: string
  pageUrl: string
}

interface ClawhubSearchResult {
  slug?: string
  displayName?: string
  summary?: string
  install?: { reference?: string }
  score?: number
  stats?: { downloads?: number; stars?: number }
  native?: {
    skill?: {
      displayName?: string
      summary?: string
      isSuspicious?: boolean
      stats?: { downloads?: number; stars?: number }
    }
  }
}

export interface ClawhubMeta {
  displayName?: string
  summary?: string
  isSuspicious?: boolean
  downloads?: number
  stars?: number
}

interface Book {
  root: string
  skillMd: string
  metaVersion?: string
  publishedAt?: string
  files: string[]
}

/** 解析 `owner/slug`、`clawhub:owner/slug` 或 `https://clawhub.ai/owner/skills/slug`。 */
export function parseClawhubRef(raw: string, version?: string): ParsedClawhubRef {
  const input = raw.trim()
  if (!input) throw new Error('ref is required')
  const base = clawhubBase()
  let owner = ''
  let slug = ''
  const url = input.match(/^https?:\/\/(?:www\.)?clawhub\.ai\/([^/?#]+)\/skills\/([^/?#]+)/i)
  if (url) {
    owner = decodeURIComponent(url[1]!)
    slug = decodeURIComponent(url[2]!)
  } else {
    const plain = input.replace(/^clawhub:/i, '')
    const parts = plain.split('/')
    if (parts.length !== 2) {
      throw new Error('ClawHub 引用格式应为 owner/slug 或 clawhub:owner/slug')
    }
    owner = parts[0]!.trim()
    slug = parts[1]!.trim()
  }
  if (!OWNER_RE.test(owner) || !OWNER_RE.test(slug)) {
    throw new Error(`无效的 ClawHub 引用：${raw}`)
  }
  const v = version?.trim()
  return {
    owner,
    slug,
    ...(v ? { version: v } : {}),
    installRef: `${owner}/${slug}`,
    pageUrl: `${base}/${encodeURIComponent(owner)}/skills/${encodeURIComponent(slug)}`,
  }
}

/** 安装前预览：只读取 ZIP 清单与 SKILL.md，不落盘。 */
export async function resolveClawhub(
  body: ResolveClawhubRefRequest,
): Promise<ResolveClawhubRefResult> {
  const parsed = parseClawhubRef(body.ref, body.version)
  const [zip, meta] = await Promise.all([
    downloadZip(parsed),
    fetchClawhubMeta(parsed.owner, parsed.slug),
  ])
  const entries = readZip(zip)
  const book = selectBook(entries)
  const skillText = readSkillMd(entries, book)
  const frontmatter = parseSkillFrontmatterText(skillText)
  const preview: ClawhubSkillPreview = {
    owner: parsed.owner,
    slug: parsed.slug,
    installRef: parsed.installRef,
    url: parsed.pageUrl,
    name: frontmatter?.name?.trim() || meta?.displayName?.trim() || parsed.slug,
    description: frontmatter?.description?.trim() || meta?.summary?.trim(),
    version: book.metaVersion ?? parsed.version,
    publishedAt: book.publishedAt,
    ownerHandle: parsed.owner,
    downloads: meta?.downloads,
    stars: meta?.stars,
    suspicious: meta?.isSuspicious,
    files: book.files,
    skillMd: skillText.slice(0, SKILL_MD_MAX_CHARS),
  }
  return {
    owner: parsed.owner,
    slug: parsed.slug,
    installRef: parsed.installRef,
    preview,
  }
}

/** ZIP 安装：必须是含 SKILL.md 的 skill 包；可疑 skill 拒绝安装。 */
export async function installClawhub(
  svc: PluginHubService,
  body: InstallClawhubRequest,
): Promise<PluginHubEntry> {
  const parsed = parseClawhubRef(body.ref, body.version)
  const [zip, meta] = await Promise.all([
    downloadZip(parsed),
    fetchClawhubMeta(parsed.owner, parsed.slug),
  ])
  if (meta?.isSuspicious) {
    throw new Error(`ClawHub 将 ${parsed.installRef} 标记为可疑，已拒绝安装`)
  }

  const entries = readZip(zip)
  const book = selectBook(entries)
  const skillText = readSkillMd(entries, book)
  const frontmatter = parseSkillFrontmatterText(skillText)
  const name =
    body.name?.trim() || frontmatter?.name?.trim() || meta?.displayName?.trim() || parsed.slug
  if (svc.store.findByName(name)) throw new Error(`plugin name already exists: ${name}`)

  const id = randomUUID()
  const incoming = join(getPluginInstallRoot(), '.incoming', id)
  const installPath = installPathFor(id)
  let committed = false
  try {
    mkdirSync(incoming, { recursive: true })
    writeEntries(entries, book.root, incoming)
    rmSync(installPath, { recursive: true, force: true })
    renameSync(incoming, installPath)

    const classified = classifyPackage(installPath)
    if (classified.kind !== 'skill') {
      throw new Error('ClawHub 包未被识别为 skill（缺少 SKILL.md）')
    }

    const config: SkillHubConfig = {
      path: installPath,
      host: 'clawhub',
      installPath,
      root: parsed.installRef,
      files: classified.skillFiles,
      source: 'clawhub',
      clawhubRef: parsed.installRef,
      ...(book.metaVersion ? { clawhubVersion: book.metaVersion } : {}),
      clawhubUrl: parsed.pageUrl,
    }
    const now = new Date().toISOString()
    const stored: StoredPluginHubEntry = {
      id,
      kind: 'skill',
      name,
      description:
        body.description?.trim() ||
        frontmatter?.description?.trim() ||
        meta?.summary?.trim() ||
        `ClawHub 安装：${parsed.installRef}`,
      config,
      installedAt: now,
      updatedAt: now,
    }
    svc.store.upsert(stored)
    committed = true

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
        ref: parsed.installRef,
        version: book.metaVersion,
        files: book.files.length,
        event: 'clawhub_install.done',
      },
      'clawhub install done',
    )
    return svc.toHubEntry(stored)
  } finally {
    if (!committed) rmSync(installPath, { recursive: true, force: true })
    rmSync(incoming, { recursive: true, force: true })
    cleanupIncomingRoot()
  }
}

async function downloadZip(parsed: ParsedClawhubRef): Promise<Buffer> {
  const params = new URLSearchParams({ slug: parsed.slug, owner: parsed.owner })
  if (parsed.version) params.set('version', parsed.version)
  const url = `${clawhubBase()}/api/v1/download?${params.toString()}`
  const res = await fetch(url, {
    headers: {
      accept: 'application/zip, application/octet-stream',
      'user-agent': 'waw-agent-plugin-hub',
    },
    signal: AbortSignal.timeout(ZIP_TIMEOUT_MS),
  })
  if (res.status === 404) {
    const suffix = parsed.version ? `@${parsed.version}` : ''
    throw new Error(`ClawHub 上未找到 skill：${parsed.installRef}${suffix}`)
  }
  if (!res.ok) {
    throw new Error(`ClawHub 下载失败：${res.status} ${res.statusText}`)
  }
  const type = res.headers.get('content-type') ?? ''
  if (type && !/zip|octet-stream/i.test(type)) {
    throw new Error(`ClawHub 返回了非 ZIP 内容：${type}`)
  }
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > ZIP_MAX_BYTES) {
    throw new Error(`ClawHub 压缩包过大（${Math.round(declared / 1024 / 1024)} MB > 上限）`)
  }
  if (!res.body) throw new Error('ClawHub 下载响应为空')

  const chunks: Buffer[] = []
  let seen = 0
  for await (const chunk of Readable.fromWeb(
    res.body as unknown as import('node:stream/web').ReadableStream,
  )) {
    const buf = Buffer.from(chunk as Uint8Array)
    seen += buf.length
    if (seen > ZIP_MAX_BYTES) {
      throw new Error(`ClawHub 压缩包超过上限 ${Math.round(ZIP_MAX_BYTES / 1024 / 1024)} MB`)
    }
    chunks.push(buf)
  }
  if (seen === 0) throw new Error('ClawHub 下载响应为空')
  return Buffer.concat(chunks)
}

/** 只取参考元数据；失败时返回 undefined，不阻断安装。 */
async function fetchClawhubMeta(owner: string, slug: string): Promise<ClawhubMeta | undefined> {
  try {
    const params = new URLSearchParams({ q: `${owner}/${slug}`, limit: '10' })
    const res = await fetch(`${clawhubBase()}/api/v1/search?${params.toString()}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(META_TIMEOUT_MS),
    })
    if (!res.ok) return undefined
    const data = (await res.json()) as { results?: ClawhubSearchResult[] }
    const hit = data.results?.find((item) => item.install?.reference === `${owner}/${slug}`)
    if (!hit) return undefined
    const skill = hit.native?.skill
    return {
      displayName: hit.displayName ?? skill?.displayName,
      summary: hit.summary ?? skill?.summary,
      isSuspicious: skill?.isSuspicious ?? false,
      downloads: skill?.stats?.downloads ?? hit.stats?.downloads,
      stars: skill?.stats?.stars ?? hit.stats?.stars,
    }
  } catch {
    return undefined
  }
}

/** 定位书根：优先根目录 SKILL.md，其次唯一的 `<dir>/SKILL.md`。 */
function selectBook(entries: ZipEntry[]): Book {
  const root = detectRoot(entries)
  const prefix = root ? `${root}/` : ''
  const files = entries
    .filter((entry) => !entry.isDir && (prefix === '' || entry.path.startsWith(prefix)))
    .map((entry) => (prefix ? entry.path.slice(prefix.length) : entry.path))
  const skillMd = files.find((file) => /^skill\.md$/i.test(file))
  if (!skillMd) throw new Error('ClawHub 包缺少 SKILL.md，无法作为 skill 安装')

  const metaPath = prefix ? `${prefix}_meta.json` : '_meta.json'
  const metaEntry = entries.find((entry) => !entry.isDir && entry.path === metaPath)
  let metaVersion: string | undefined
  let publishedAt: string | undefined
  if (metaEntry) {
    try {
      const parsed = JSON.parse(metaEntry.data.toString('utf8')) as {
        version?: string
        publishedAt?: number
      }
      metaVersion = parsed.version?.trim() || undefined
      if (typeof parsed.publishedAt === 'number') {
        publishedAt = new Date(parsed.publishedAt).toISOString()
      }
    } catch {
      // _meta.json 损坏不影响安装
    }
  }
  return { root, skillMd, metaVersion, publishedAt, files }
}

function detectRoot(entries: ZipEntry[]): string {
  if (entries.some((entry) => !entry.isDir && /^skill\.md$/i.test(entry.path))) return ''
  const roots = new Set<string>()
  for (const entry of entries) {
    if (entry.isDir) continue
    const match = entry.path.match(/^([^/]+)\/skill\.md$/i)
    if (match) roots.add(match[1]!)
  }
  if (roots.size === 1) return [...roots][0]!
  throw new Error('ClawHub 包结构异常：无法定位 SKILL.md 所在目录')
}

function readSkillMd(entries: ZipEntry[], book: Book): string {
  const fullPath = book.root ? `${book.root}/${book.skillMd}` : book.skillMd
  const entry = entries.find((item) => !item.isDir && item.path === fullPath)
  if (!entry) throw new Error(`ClawHub 包缺少 ${fullPath}`)
  return entry.data.toString('utf8')
}

function writeEntries(entries: ZipEntry[], root: string, dest: string): void {
  const prefix = root ? `${root}/` : ''
  const destRoot = resolve(dest)
  for (const entry of entries) {
    if (entry.isDir) continue
    if (prefix && !entry.path.startsWith(prefix)) continue
    const relative = prefix ? entry.path.slice(prefix.length) : entry.path
    if (!relative) continue
    const target = resolve(destRoot, ...relative.split('/'))
    if (target !== destRoot && !target.startsWith(`${destRoot}${sep}`)) {
      throw new Error(`压缩包路径越界：${entry.path}`)
    }
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, entry.data)
  }
}

function cleanupIncomingRoot(): void {
  const incomingRoot = join(getPluginInstallRoot(), '.incoming')
  try {
    if (existsSync(incomingRoot) && readdirSync(incomingRoot).length === 0) {
      rmSync(incomingRoot, { recursive: true })
    }
  } catch {
    // 目录不存在或非空都无需处理
  }
}

function clawhubBase(): string {
  return (process.env.CLAWHUB_URL ?? DEFAULT_BASE).replace(/\/+$/, '')
}

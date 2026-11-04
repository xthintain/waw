/**
 * ClawHub skill books.
 *
 * ClawHub has no detail endpoint: the only way to know what a skill contains is
 * to download it. Preview therefore downloads the same ZIP that install would,
 * reads SKILL.md out of it, and adds what `/api/v1/search` knows (display name,
 * stats, and the moderation flag that blocks installation).
 */
import { readZip, type ZipEntry } from './zip-archive.js'
import { parseClawhubRef, clawhubBase } from './refs.js'
import { fetchWithTimeout, readBodyCapped, envMb, envMs, USER_AGENT } from './http.js'
import { parseSkillFrontmatterText } from './frontmatter.js'
import { SKILL_FILES_MAX, SKILL_MD_MAX_CHARS } from './types.js'
import type { ClawhubSkillPreview, ParsedClawhubSkillRef, SkillResolveResult } from './types.js'

export interface ClawhubMeta {
  displayName?: string
  summary?: string
  isSuspicious: boolean
  downloads?: number
  stars?: number
}

interface SearchResultItem {
  slug?: string
  ownerHandle?: string
  displayName?: string
  summary?: string
  install?: { reference?: string }
  native?: { skill?: { isSuspicious?: boolean; stats?: { downloads?: number; stars?: number } } }
  stats?: { downloads?: number; stars?: number }
}

export async function downloadClawhubZip(parsed: ParsedClawhubSkillRef): Promise<Buffer> {
  const params = new URLSearchParams({ slug: parsed.slug, owner: parsed.owner })
  if (parsed.version) params.set('version', parsed.version)
  const res = await fetchWithTimeout(
    `${clawhubBase()}/api/v1/download?${params.toString()}`,
    { headers: { accept: 'application/zip, application/octet-stream', 'user-agent': USER_AGENT } },
    envMs('CLAWHUB_TIMEOUT_MS', 30_000),
  )
  if (res.status === 404) {
    throw new Error(
      `ClawHub 上未找到 skill：${parsed.installRef}${parsed.version ? `@${parsed.version}` : ''}`,
    )
  }
  if (!res.ok) throw new Error(`ClawHub 下载失败：${res.status} ${res.statusText}`)
  const type = res.headers.get('content-type') ?? ''
  if (type && !/zip|octet-stream/i.test(type)) {
    throw new Error(`ClawHub 返回了非 ZIP 内容：${type}`)
  }
  const buf = await readBodyCapped(
    res,
    envMb('CLAWHUB_ZIP_MAX_MB', 20) * 1024 * 1024,
    'ClawHub 压缩包',
  )
  if (buf.length === 0) throw new Error('ClawHub 下载响应为空')
  return buf
}

/** Best-effort metadata: a failed search must not block a preview or install. */
export async function fetchClawhubMeta(
  parsed: ParsedClawhubSkillRef,
): Promise<ClawhubMeta | undefined> {
  try {
    const q = encodeURIComponent(`${parsed.owner}/${parsed.slug}`)
    const res = await fetchWithTimeout(
      `${clawhubBase()}/api/v1/search?q=${q}&limit=10`,
      { headers: { accept: 'application/json', 'user-agent': USER_AGENT } },
      6_000,
    )
    if (!res.ok) return undefined
    const body = (await res.json()) as { results?: SearchResultItem[] }
    const item = body.results?.find(
      (r) => r.install?.reference === `${parsed.owner}/${parsed.slug}`,
    )
    if (!item) return undefined
    const stats = item.native?.skill?.stats ?? item.stats
    return {
      displayName: item.displayName,
      summary: item.summary,
      isSuspicious: Boolean(item.native?.skill?.isSuspicious),
      ...(typeof stats?.downloads === 'number' ? { downloads: stats.downloads } : {}),
      ...(typeof stats?.stars === 'number' ? { stars: stats.stars } : {}),
    }
  } catch {
    return undefined
  }
}

export interface SelectedBook {
  /** Directory inside the archive holding SKILL.md; '' means the archive root. */
  root: string
  files: string[]
  skillMd: string
  metaVersion?: string
  publishedAt?: string
}

/**
 * Find the book inside an archive.
 *
 * ClawHub publishes a flat `SKILL.md`, but a few skills nest one directory deep;
 * two or more candidate roots is ambiguous and refused rather than guessed.
 */
export function selectBook(entries: ZipEntry[]): SelectedBook {
  const filesByPath = new Map(entries.filter((e) => !e.isDir).map((e) => [e.path, e]))
  const rootSkill = [...filesByPath.keys()].find((p) => /^skill\.md$/i.test(p))
  let root = ''
  if (!rootSkill) {
    const dirs = new Set<string>()
    for (const path of filesByPath.keys()) {
      const m = /^([^/]+)\/skill\.md$/i.exec(path)
      if (m) dirs.add(m[1]!)
    }
    if (dirs.size !== 1) {
      throw new Error('ClawHub 包结构异常：无法定位 SKILL.md 所在目录')
    }
    root = [...dirs][0]!
  }

  const prefix = root ? `${root}/` : ''
  const files = [...filesByPath.keys()]
    .filter((p) => p.startsWith(prefix))
    .map((p) => (prefix ? p.slice(prefix.length) : p))
    .sort(
      (a, b) =>
        (/^skill\.md$/i.test(a) ? -1 : 0) - (/^skill\.md$/i.test(b) ? -1 : 0) || a.localeCompare(b),
    )

  const skillPath = files.find((p) => /^skill\.md$/i.test(p))
  if (!skillPath) throw new Error('ClawHub 包缺少 SKILL.md，无法作为 skill 安装')
  const skillText = filesByPath.get(`${prefix}${skillPath}`)!.data.toString('utf8')

  let metaVersion: string | undefined
  let publishedAt: string | undefined
  const metaEntry = filesByPath.get(`${prefix}_meta.json`)
  if (metaEntry) {
    try {
      const meta = JSON.parse(metaEntry.data.toString('utf8')) as {
        version?: unknown
        publishedAt?: unknown
      }
      if (typeof meta.version === 'string' && meta.version.trim()) metaVersion = meta.version.trim()
      if (typeof meta.publishedAt === 'number')
        publishedAt = new Date(meta.publishedAt).toISOString()
      else if (typeof meta.publishedAt === 'string') publishedAt = meta.publishedAt
    } catch {
      // A broken _meta.json only costs the version badge.
    }
  }

  return {
    root,
    files: files.slice(0, SKILL_FILES_MAX),
    skillMd:
      skillText.length > SKILL_MD_MAX_CHARS
        ? `${skillText.slice(0, SKILL_MD_MAX_CHARS)}\n…（已截断）`
        : skillText,
    ...(metaVersion ? { metaVersion } : {}),
    ...(publishedAt ? { publishedAt } : {}),
  }
}

/** Preview a ClawHub skill (downloads the ZIP it would install). */
export async function resolveClawhubSkill(req: {
  ref: string
  version?: string
}): Promise<SkillResolveResult> {
  const parsed = parseClawhubRef(req.ref, req.version)
  const [zip, meta] = await Promise.all([downloadClawhubZip(parsed), fetchClawhubMeta(parsed)])
  const book = selectBook(readZip(zip))
  const frontmatter = parseSkillFrontmatterText(book.skillMd)

  const preview: ClawhubSkillPreview = {
    name: frontmatter?.name || meta?.displayName || parsed.slug,
    ...(frontmatter?.description || meta?.summary
      ? { description: frontmatter?.description || meta?.summary }
      : {}),
    ...(book.metaVersion || parsed.version ? { version: book.metaVersion ?? parsed.version } : {}),
    ...(book.publishedAt ? { publishedAt: book.publishedAt } : {}),
    files: book.files,
    skillMd: book.skillMd,
    owner: parsed.owner,
    slug: parsed.slug,
    installRef: parsed.installRef,
    url: parsed.pageUrl,
    ...(meta?.downloads !== undefined ? { downloads: meta.downloads } : {}),
    ...(meta?.stars !== undefined ? { stars: meta.stars } : {}),
    suspicious: Boolean(meta?.isSuspicious),
  }

  return {
    source: 'clawhub',
    ref: parsed.installRef,
    installRef: parsed.installRef,
    preview,
  }
}

/**
 * Install a skill book from GitHub or ClawHub into `<skillsDir>/<id>`.
 *
 * The book is written under `.incoming/<id>` first and renamed into place, so a
 * failed download or a hostile archive never leaves a half-written book the
 * model would read. Nothing here executes anything the archive contains.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readZip, type ZipEntry } from './zip-archive.js'
import { parseClawhubRef, parseGithubRef } from './refs.js'
import { downloadGithubZip } from './github.js'
import { downloadClawhubZip, fetchClawhubMeta, selectBook } from './clawhub.js'
import { parseSkillFrontmatterText } from './frontmatter.js'
import { BUILTIN_SKILL_ID_SET } from './builtin.js'
import { isReservedWindowsDeviceName, validateRelativeSegments } from './path-safety.js'
import { SKILL_FILES_MAX } from './types.js'
import type { SkillInstallRequest, SkillInstallResult, SkillSource } from './types.js'
import type { PluginServer } from '../types.js'

export interface InstallDeps {
  /** Only `listServers` is used, to refuse a colliding id or display name. */
  hub: { listServers(): PluginServer[] }
  skillsDir: string
}

export interface InstalledSkill {
  id: string
  server: PluginServer
  result: SkillInstallResult
}

interface Book {
  root: string
  files: string[]
  skillMd: string
  version?: string
}

export async function installSkill(
  deps: InstallDeps,
  req: SkillInstallRequest,
): Promise<InstalledSkill> {
  const source: SkillSource = req.source
  const github = source === 'github' ? parseGithubRef(req.ref, refOverrides(req)) : undefined
  const clawhub = source === 'clawhub' ? parseClawhubRef(req.ref, req.version) : undefined
  const installRef = github?.installRef ?? clawhub!.installRef

  const entries = github
    ? stripArchiveRoot(readZip(await downloadGithubZip(github)))
    : await clawhubBookEntries(req)
  const book = github
    ? bookAt(entries, github.subdir ?? detectRoot(entries))
    : selectBookAsBook(entries, req.version)
  const frontmatter = parseSkillFrontmatterText(book.skillMd)

  const fallback = source === 'github' ? uniqueRepoName(req.ref) : slugOf(req.ref)
  const name = (req.name?.trim() || frontmatter?.name || fallback).trim()
  const id = slugify(name)
  if (!id) throw new Error(`无法从名称推导安装 id：${name}`)

  // A shipped book's id is program-owned even if the user deleted its directory:
  // writing one there would be silently replaced on the next boot, and the market
  // would be stealing a name the prompt index already means.
  if (BUILTIN_SKILL_ID_SET.has(id)) {
    throw new Error(`"${id}" 是内置 skill 的 id，请换一个名字安装`)
  }

  const collision = deps.hub.listServers().find((s) => s.id === id || s.name === name)
  if (collision) {
    throw new Error(`skill id 或名称已被占用：${name}（现有 ${collision.id}）`)
  }

  const target = join(deps.skillsDir, id)
  if (existsSync(target)) throw new Error(`skill 目录已存在：${target}`)

  writeBook(entries, book.root, deps.skillsDir, id, target)

  const files = book.files.slice(0, SKILL_FILES_MAX)
  const description = req.description?.trim() || frontmatter?.description || undefined

  const server: PluginServer = {
    id,
    name,
    transport: 'file',
    origin: 'skill',
    skill: {
      source,
      ref: installRef,
      ...(book.version ? { version: book.version } : {}),
      ...(description ? { description } : {}),
      files,
      installedAt: new Date().toISOString(),
      ...(github
        ? {
            githubRepo: `${github.owner}/${github.repo}`,
            ...(github.ref ? { githubRef: github.ref } : {}),
            ...(github.subdir ? { subdir: github.subdir } : {}),
          }
        : {
            clawhubRef: clawhub!.installRef,
            clawhubUrl: clawhub!.pageUrl,
            ...(book.version ? { clawhubVersion: book.version } : {}),
          }),
    },
  }

  return {
    id,
    server,
    result: {
      ok: true,
      id,
      name,
      kind: 'skill',
      status: 'active',
      installPath: target,
      source,
      ref: installRef,
      ...(book.version ? { version: book.version } : {}),
      files,
      ...(description ? { description } : {}),
    },
  }
}

function refOverrides(req: SkillInstallRequest): { version?: string; subdir?: string } {
  return {
    ...(req.version ? { version: req.version } : {}),
    ...(req.subdir ? { subdir: req.subdir } : {}),
  }
}

async function clawhubBookEntries(req: SkillInstallRequest): Promise<ZipEntry[]> {
  const parsed = parseClawhubRef(req.ref, req.version)
  const [zip, meta] = await Promise.all([downloadClawhubZip(parsed), fetchClawhubMeta(parsed)])
  // Re-checked here, not only in the preview: the caller may be the model.
  if (meta?.isSuspicious) {
    throw new Error(`ClawHub 将 ${parsed.installRef} 标记为可疑，已拒绝安装`)
  }
  return readZip(zip)
}

/**
 * codeload archives put everything under one `<repo>-<ref>/` directory. The name
 * is not stable for refs containing `/`, so strip whatever the single shared
 * first segment is — never a literal pattern.
 */
export function stripArchiveRoot(entries: ZipEntry[]): ZipEntry[] {
  const files = entries.filter((e) => !e.isDir)
  if (files.length === 0) return entries
  const nested = files.map((e) => e.path.includes('/'))
  if (!nested.every(Boolean)) return entries
  const roots = new Set(files.map((e) => e.path.split('/')[0]!))
  if (roots.size !== 1) return entries
  const root = [...roots][0]!
  const strip = (p: string): string => (p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p)
  return entries
    .map((e) => ({ ...e, path: strip(e.path) }))
    .filter((e) => e.path.length > 0 && e.path !== root)
}

/**
 * ClawHub archives carry their version in `_meta.json`; `selectBook` is the one
 * place that reads it, so install reuses it instead of parsing the file twice.
 */
function selectBookAsBook(entries: ZipEntry[], requestedVersion?: string): Book {
  const selected = selectBook(entries)
  const version = selected.metaVersion ?? requestedVersion?.trim() ?? undefined
  return {
    root: selected.root,
    files: selected.files,
    skillMd: selected.skillMd,
    ...(version ? { version } : {}),
  }
}

/** The book root: the archive root, or the single directory that holds SKILL.md. */
function detectRoot(entries: ZipEntry[]): string {
  const files = entries.filter((e) => !e.isDir)
  if (files.some((e) => /^skill\.md$/i.test(e.path))) return ''
  const dirs = new Set<string>()
  for (const entry of files) {
    const m = /^([^/]+)\/skill\.md$/i.exec(entry.path)
    if (m) dirs.add(m[1]!)
  }
  if (dirs.size === 1) return [...dirs][0]!
  throw new Error(
    '仓库中没有可定位的 SKILL.md：这不是 skill 书。MCP 插件/工具请用 npm 包名安装（plugin::install ref=<package>）',
  )
}

function bookAt(entries: ZipEntry[], root: string): Book {
  const prefix = root ? `${root}/` : ''
  const files = entries
    .filter((e) => !e.isDir && e.path.startsWith(prefix))
    .map((e) => (prefix ? e.path.slice(prefix.length) : e.path))
    .sort(
      (a, b) =>
        (/^skill\.md$/i.test(a) ? -1 : 0) - (/^skill\.md$/i.test(b) ? -1 : 0) || a.localeCompare(b),
    )
  const skillPath = files.find((p) => /^skill\.md$/i.test(p))
  if (!skillPath) {
    throw new Error(`${root || '仓库'} 目录下缺少 SKILL.md，无法作为 skill 安装`)
  }
  const skillEntry = entries.find((e) => !e.isDir && e.path === `${prefix}${skillPath}`)!
  return { root, files, skillMd: skillEntry.data.toString('utf8') }
}

const MAX_BOOK_ENTRIES = 2000
const MAX_BOOK_BYTES = 50 * 1024 * 1024

function writeBook(
  entries: ZipEntry[],
  root: string,
  skillsDir: string,
  id: string,
  target: string,
): void {
  if (entries.length > MAX_BOOK_ENTRIES) {
    throw new Error(`压缩包条目过多（${entries.length} > ${MAX_BOOK_ENTRIES}）`)
  }
  const incomingRoot = join(skillsDir, '.incoming')
  // A unique staging dir per attempt: a killed install must never make the next
  // one collide with its leftovers.
  const staging = join(incomingRoot, `${id}-${randomUUID().slice(0, 8)}`)
  const prefix = root ? `${root}/` : ''
  let committed = false
  let writtenBytes = 0
  try {
    mkdirSync(staging, { recursive: true })
    const canonicalStaging = realpathSync(staging)
    for (const entry of entries) {
      if (entry.isDir || !entry.path.startsWith(prefix)) continue
      const relative = prefix ? entry.path.slice(prefix.length) : entry.path
      if (!relative) continue
      const segments = relative.split('/')
      const unsafe = validateRelativeSegments(segments)
      if (unsafe) throw new Error(`压缩包包含不安全的路径段（${unsafe}）：${entry.path}`)
      writtenBytes += entry.data.length
      if (writtenBytes > MAX_BOOK_BYTES) throw new Error('压缩包解压后体积超过上限')
      const dest = resolve(staging, ...segments)
      if (dest === staging || !dest.startsWith(`${staging}${sep}`)) {
        throw new Error(`压缩包路径越界：${entry.path}`)
      }
      mkdirSync(dirname(dest), { recursive: true })
      // Second check on the canonical destination: staging may itself sit under
      // a symlink (e.g. a linked config dir), and no entry may escape it or
      // land on a pre-existing symlink.
      const canonicalParent = realpathSync(dirname(dest))
      if (
        canonicalParent !== canonicalStaging &&
        !canonicalParent.startsWith(`${canonicalStaging}${sep}`)
      ) {
        throw new Error(`压缩包路径越界：${entry.path}`)
      }
      const canonicalDest = join(canonicalParent, basename(dest))
      if (
        canonicalDest === canonicalStaging ||
        !canonicalDest.startsWith(`${canonicalStaging}${sep}`)
      ) {
        throw new Error(`压缩包路径越界：${entry.path}`)
      }
      let destStat: ReturnType<typeof lstatSync> | null = null
      try {
        destStat = lstatSync(dest)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
      if (destStat?.isSymbolicLink()) {
        throw new Error(`压缩包目标不能是符号链接：${entry.path}`)
      }
      writeFileSync(dest, entry.data)
    }
    mkdirSync(skillsDir, { recursive: true })
    renameSync(staging, target)
    committed = true
  } finally {
    if (!committed) rmSync(staging, { recursive: true, force: true })
    try {
      if (existsSync(incomingRoot) && readdirSync(incomingRoot).length === 0) {
        rmSync(incomingRoot, { recursive: true, force: true })
      }
    } catch {
      // Cleanup is best-effort; the book itself is what matters.
    }
  }
}

/** `acme/skills/skills/pdf@main` → `pdf`, used when SKILL.md has no name. */
function uniqueRepoName(ref: string): string {
  const base = ref.split('@')[0]!.replace(/\/+$/, '')
  return base.split('/').pop() || 'skill'
}

function slugOf(ref: string): string {
  const base = ref.replace(/[?#].*$/, '').replace(/\/+$/, '')
  return base.split('/').pop() || 'skill'
}

/** A file-system-safe, readable id. Collisions are refused by the caller. */
export function slugify(name: string): string {
  // Strip trailing dots/hyphens BOTH before and after the length cut: slicing
  // after the strip can leave a trailing dot, which Win32 aliases to the
  // dotless directory name (C428).
  let slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60)
    .replace(/^[-.]+|[-.]+$/g, '')
  if (!slug || slug === '.' || slug === '..') return ''
  if (/[ .:]$/.test(slug) || slug.includes(':')) return ''
  if (isReservedWindowsDeviceName(slug)) return ''
  slug = slug.replace(/[-.]+$/, '')
  return slug
}

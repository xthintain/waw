/**
 * Pure decisions for the skill-market panel.
 *
 * Kept out of the component so the rules that matter — GitHub's search quota,
 * what may be installed, which directory a multi-book repository should open on
 * — can be tested without a DOM or a host.
 */
import type {
  TuiGithubSkillPreview,
  TuiSkillMarketHit,
  TuiSkillPreview,
  TuiMarketSource,
} from '../agent/tui-types'

export const MARKET_LIMIT_DEFAULT = 10

/** The host clamps too; this keeps the UI from ever asking for an unclamped value. */
export function clampLimit(raw: number | string | undefined): number {
  const n = typeof raw === 'number' ? raw : Number(raw ?? '')
  if (!Number.isFinite(n) || n <= 0) return MARKET_LIMIT_DEFAULT
  return Math.min(Math.max(1, Math.trunc(n)), 30)
}

/** GitHub search needs two characters; the panel debounces on top of this. */
export function marketQueryReady(q: string): boolean {
  return q.trim().length >= 2
}

/**
 * Installable now? A suspicious ClawHub skill is refused at the host as well —
 * this is the button state, not the security boundary.
 */
export function canInstall(preview: TuiSkillPreview | null, busy: boolean): boolean {
  if (busy || !preview) return false
  if ('suspicious' in preview && preview.suspicious) return false
  return preview.files.length > 0 && Boolean(preview.name.trim())
}

export function isGithubPreview(preview: TuiSkillPreview): preview is TuiGithubSkillPreview {
  return 'subdirs' in preview
}

/** Full name when the market knows it (GitHub), slug otherwise. */
export function previewTitle(preview: TuiSkillPreview): string {
  return isGithubPreview(preview) ? preview.fullName : `${preview.owner}/${preview.slug}`
}

/** One line of facts under the title; omits whatever is absent. */
export function previewSummary(preview: TuiSkillPreview): string {
  const bits = [`${preview.files.length} 个文件`]
  if (preview.version) bits.push(`v${preview.version}`)
  if (preview.stars !== undefined) bits.push(`★ ${preview.stars}`)
  if ('downloads' in preview && preview.downloads !== undefined) {
    bits.push(`↓ ${preview.downloads}`)
  }
  if ('license' in preview && preview.license) bits.push(preview.license)
  if ('language' in preview && preview.language) bits.push(preview.language)
  return bits.join(' · ')
}

/**
 * Which subdirectory to preselect for a repository that holds several books.
 *
 * A directory that *contains* a book somewhere below (`hasSkills`) is not a book
 * root — installing it fails for lack of SKILL.md at its top. So the shallowest
 * directory with its own SKILL.md wins, and the repository root is preferred when
 * it is itself a book. Repositories whose metadata predates `hasSkillMd` fall
 * back to the old `hasSkills` choice.
 */
export function pickSubdir(preview: TuiGithubSkillPreview): string {
  if (preview.files.some((f) => /^skill\.md$/i.test(f))) return ''
  const books = sorted(preview.subdirs.filter((s) => s.hasSkillMd === true))
  if (books[0]) return books[0].dir
  const containers = sorted(preview.subdirs.filter((s) => s.hasSkills))
  return containers[0]?.dir ?? ''
}

/**
 * Options for the subdirectory picker: the root plus each book root.
 *
 * When the host reports real book roots only those are offered; otherwise every
 * directory with a book below is listed (best effort for older host versions).
 */
export function subdirOptions(
  preview: TuiGithubSkillPreview,
): Array<{ value: string; label: string }> {
  const books = sorted(preview.subdirs.filter((s) => s.hasSkillMd === true))
  const eligible = books.length > 0 ? books : sorted(preview.subdirs.filter((s) => s.hasSkills))
  const options = [{ value: '', label: '仓库根目录' }]
  for (const entry of eligible) options.push({ value: entry.dir, label: entry.dir })
  return options
}

/**
 * A query that already *is* a reference (`owner/repo`, `owner/repo/subdir`,
 * `owner/slug`) needs no search: it can be previewed directly. Saves GitHub's
 * small anonymous quota and lands on the exact book the user named.
 */
export function directRef(query: string, source: TuiMarketSource): TuiSkillMarketHit | null {
  const q = query.trim()
  if (!q || /\s/.test(q)) return null
  const parts = q.split('/')
  if (parts.length < 2 || parts.length > 5) return null
  if (parts.some((p) => !p || p === '.' || p === '..')) return null
  if (parts.length > 2 && source !== 'github') return null
  const [, repo] = parts
  return {
    source,
    installRef: q,
    name: source === 'github' ? repo : q,
    description: '直接使用这个引用，不搜索',
  }
}

function sorted<T extends { dir: string }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => depth(a.dir) - depth(b.dir) || a.dir.localeCompare(b.dir))
}

function depth(dir: string): number {
  return dir.split('/').filter(Boolean).length
}

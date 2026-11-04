/**
 * Skill books: a directory holding SKILL.md that the model reads rather than calls.
 *
 * The shapes here are the market/preview/US install contracts. They are kept in
 * this module so the hub, the desktop host routes and the tools all describe a
 * skill book the same way.
 */

export type SkillSource = 'github' | 'clawhub'

/** Where a ref points. `npm` is the channel `plugin::install` already had. */
export type SkillRefKind = 'npm' | 'github' | 'clawhub'

export interface ParsedGithubSkillRef {
  owner: string
  repo: string
  /** branch / tag / SHA; absent means the repository's default branch. */
  ref?: string
  /** Book root relative to the repository root; absent means the root. */
  subdir?: string
  /** Canonical ref: owner/repo[/subdir][@ref]. */
  installRef: string
}

export interface ParsedClawhubSkillRef {
  owner: string
  slug: string
  version?: string
  /** Canonical ref: owner/slug. */
  installRef: string
  pageUrl: string
}

export interface SkillMarketHit {
  source: SkillSource
  /** owner/repo (GitHub) or owner/slug (ClawHub) — what install accepts. */
  installRef: string
  name: string
  description?: string
  version?: string
  stars?: number
  url?: string
  /** Source-specific extras rendered verbatim by the UI (downloads, updatedAt…). */
  meta?: Record<string, string | number | boolean>
}

export interface SkillMarketSearchRequest {
  q: string
  sources?: SkillSource[]
  limit?: number
}

export interface SkillMarketSearchResult {
  query: string
  hits: SkillMarketHit[]
  /** Per-source failures. One source failing never fails the search. */
  errors?: Array<{ source: SkillSource; message: string }>
  /** GitHub answered 403/429 — the UI shows a hint instead of "no results". */
  rateLimited?: boolean
}

export interface SkillPreviewBase {
  name: string
  description?: string
  version?: string
  /** Book-root-relative paths; SKILL.md first. */
  files: string[]
  /** SKILL.md body, truncated (see SKILL_MD_MAX_CHARS). */
  skillMd?: string
}

export interface GithubSkillCandidate {
  /** Repository-relative directory holding SKILL.md; '' is the repository root. */
  dir: string
  skillMd: string
  name?: string
  description?: string
}

export interface GithubSkillPreview extends SkillPreviewBase {
  fullName: string
  defaultBranch: string
  stars: number
  license?: string
  language?: string
  readme?: string
  skillCandidates: GithubSkillCandidate[]
  subdirs: Array<{ dir: string; hasSkills: boolean; hasSkillMd?: boolean }>
}

export interface ClawhubSkillPreview extends SkillPreviewBase {
  owner: string
  slug: string
  installRef: string
  url: string
  publishedAt?: string
  downloads?: number
  stars?: number
  /** ClawHub's own moderation flag. Never install when true. */
  suspicious?: boolean
}

export type SkillResolveRequest =
  | { source: 'github'; ref: string; version?: string; subdir?: string }
  | { source: 'clawhub'; ref: string; version?: string }

export interface SkillResolveResult {
  source: SkillSource
  ref: string
  installRef: string
  subdir?: string
  preview: GithubSkillPreview | ClawhubSkillPreview
}

export interface SkillInstallRequest {
  source: SkillSource
  ref: string
  version?: string
  subdir?: string
  name?: string
  description?: string
}

export interface SkillInstallResult {
  ok: true
  id: string
  name: string
  kind: 'skill'
  status: 'active'
  installPath: string
  source: SkillSource
  ref: string
  version?: string
  files: string[]
  description?: string
}

/** SKILL.md excerpts are capped so a preview never floods a prompt or a panel. */
export const SKILL_MD_MAX_CHARS = 16_000

/** A book never contributes more than this many paths to its metadata. */
export const SKILL_FILES_MAX = 200

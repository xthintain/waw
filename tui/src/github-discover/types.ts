/**
 * Shared types for the built-in GitHub ecosystem discovery engine
 * (plugins, MCP servers, skills, and related projects).
 */

export type DiscoverKind = 'all' | 'skill' | 'mcp' | 'plugin' | 'project'
export type DetectedKind = 'skill' | 'mcp' | 'plugin' | 'project'
export type TokenSource = 'env' | 'file' | 'none'

export interface GithubRateLimitBucket {
  limit: number
  remaining: number
  /** ISO-8601 UTC timestamp when the bucket resets. */
  resetAt: string
}

export interface GithubTokenStatus {
  configured: boolean
  source: TokenSource
  /** Masked preview like `ghp_••••a1b2`; never the raw secret. */
  tokenHint: string
  /** Whether a file token exists even when `GITHUB_TOKEN` env currently overrides it. */
  hasFileToken: boolean
  login?: string
  name?: string
  valid?: boolean
  error?: string
  scopes?: string[]
  rateLimit?: {
    core?: GithubRateLimitBucket
    search?: GithubRateLimitBucket
    codeSearch?: GithubRateLimitBucket
  }
}

export interface QueryCorrection {
  from: string
  to: string
}

export interface QueryTranslation {
  from: string
  to: string[]
}

export interface PlannedLane {
  id: string
  api: 'repos' | 'code'
  q: string
  weight: number
  label: string
  sort?: 'stars' | 'updated'
  perPage?: number
}

export interface QueryConcept {
  /** Display form from the user's query (or corrected term). */
  source: string
  /** Alternative normalized English/alias tokens that satisfy this concept. */
  variants: string[]
  /** Whether this concept is just a category keyword (e.g. `mcp`, `skill`, `插件`). */
  isCategoryWord: boolean
}

export interface QueryPlan {
  raw: string
  normalized: string
  kind: DiscoverKind
  inferredKind: DiscoverKind
  /** Non-empty when the query directly names `owner/repo` or a GitHub repo URL. */
  directRepo?: string
  /** Core non-category concepts used for local fuzzy re-ranking. */
  concepts: QueryConcept[]
  /** Cleaned English/ASCII tokens used for GitHub query construction. */
  englishTerms: string[]
  /** Preserved CJK terms (useful for Chinese open-source projects). */
  cjkTerms: string[]
  corrections: QueryCorrection[]
  translations: QueryTranslation[]
  lanes: PlannedLane[]
}

export interface DiscoverSignals {
  hasSkillMd: boolean
  skillPaths: string[]
  mcpHints: string[]
  pluginHints: string[]
  officialOrg: boolean
  archived: boolean
  topics: string[]
}

export type InstallKind = 'skill' | 'mcp-npx' | 'mcp-uvx' | 'plugin' | 'repo'

export interface DiscoverHit {
  fullName: string
  owner: string
  repo: string
  url: string
  description: string
  kind: DetectedKind
  secondaryKinds: DetectedKind[]
  /** 0..100 normalized relevance score. */
  score: number
  stars: number
  forks: number
  language: string
  license: string
  updatedAt: string
  defaultBranch: string
  matchReasons: string[]
  signals: DiscoverSignals
  installRef: string
  installKind: InstallKind
  installCommand?: string
  /** Subdirectory inside a multi-skill repository if identified via code search. */
  skillSubdir?: string
}

export interface ExecutedLaneSummary {
  id: string
  api: 'repos' | 'code'
  q: string
  label: string
  count: number
  error?: string
}

export interface DiscoverSearchOptions {
  query: string
  kind?: DiscoverKind
  language?: string
  limit?: number
  includeCode?: boolean
  configDir?: string
  /** Optional bypass of in-memory cache (for benchmarks or explicit refresh). */
  bypassCache?: boolean
}

export interface DiscoverSearchResult {
  query: string
  kind: DiscoverKind
  authMode: 'token' | 'anonymous'
  elapsedMs: number
  cached: boolean
  corrections: QueryCorrection[]
  translations: QueryTranslation[]
  lanesRun: ExecutedLaneSummary[]
  rateLimited: boolean
  rateLimit?: GithubRateLimitBucket
  warnings: string[]
  hits: DiscoverHit[]
}

export interface DetectedMcpConfig {
  file: string
  packageName?: string
  command?: string
  args?: string[]
  transport?: 'stdio' | 'http' | 'sse'
  url?: string
  rawSnippet?: string
}

export interface InstallSuggestion {
  kind: 'skill' | 'mcp-stdio' | 'mcp-http' | 'plugin' | 'clone'
  label: string
  ref?: string
  subdir?: string
  id?: string
  command?: string
  args?: string[]
  url?: string
}

export interface RepoInspectResult {
  fullName: string
  url: string
  description: string
  stars: number
  forks: number
  language: string
  license: string
  defaultBranch: string
  updatedAt: string
  topics: string[]
  kind: DetectedKind
  readmeExcerpt: string
  readmeTruncated: boolean
  skillPaths: string[]
  pluginFiles: string[]
  mcpConfigs: DetectedMcpConfig[]
  installSuggestions: InstallSuggestion[]
  rootFiles: string[]
}

/**
 * Public entry point for the GitHub ecosystem discovery domain.
 */
export type {
  DetectedKind,
  DetectedMcpConfig,
  DiscoverHit,
  DiscoverKind,
  DiscoverSearchOptions,
  DiscoverSearchResult,
  DiscoverSignals,
  ExecutedLaneSummary,
  GithubRateLimitBucket,
  GithubTokenStatus,
  InstallKind,
  InstallSuggestion,
  PlannedLane,
  QueryConcept,
  QueryCorrection,
  QueryPlan,
  QueryTranslation,
  RepoInspectResult,
  TokenSource,
} from './types.js'

export {
  GithubCredentialError,
  buildGithubHeaders,
  clearGithubToken,
  getDefaultGithubConfigDir,
  githubConfigPath,
  maskGithubToken,
  onGithubTokenChanged,
  probeGithubToken,
  readGithubTokenState,
  resolveGithubToken,
  resolveGithubTokenSync,
  saveGithubToken,
  setDefaultGithubConfigDir,
  validateGithubTokenFormat,
} from './credentials.js'

export {
  bigramDice,
  correctTypo,
  damerauLevenshtein,
  extractDirectRepo,
  planGithubSearch,
  tokenizeQuery,
} from './query-planner.js'

export { classifyCandidate, rankDiscoverCandidates, type RawRepoCandidate } from './fuzzy-ranker.js'

export { clearDiscoverSearchCache, searchGithubDiscover } from './github-client.js'

export {
  cleanReadmeExcerpt,
  extractMcpHintsFromReadme,
  inspectGithubRepo,
} from './repo-inspector.js'

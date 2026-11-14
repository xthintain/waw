/**
 * Skill books: market search, preview, install, read and remove.
 *
 * One entry point so the model tools, the host routes and the desktop bridge all
 * reach the same implementation instead of re-deriving paths and limits.
 */
export * from './types.js'
export { readZip } from './zip-archive.js'
export type { ZipEntry } from './zip-archive.js'
export { parseSkillFrontmatterText } from './frontmatter.js'
export type { SkillMeta } from './frontmatter.js'
export {
  classifySkillRef,
  clawhubBase,
  normalizeSubdir,
  parseClawhubRef,
  parseGithubRef,
} from './refs.js'
export { resolveGithubSkill, downloadGithubZip } from './github.js'
export { resolveClawhubSkill, downloadClawhubZip, fetchClawhubMeta } from './clawhub.js'
export {
  clearSkillMarketCache,
  searchClawhub,
  searchGithubRepos,
  searchSkillMarket,
} from './search.js'
export { installSkill, slugify } from './install.js'
export type { InstallDeps, InstalledSkill } from './install.js'
export { removeSkillDir } from './remove.js'
export {
  BUILTIN_SKILL_IDS,
  BUILTIN_SKILL_ID_SET,
  BUILTIN_SKILLS_VERSION,
  readBuiltinBooks,
  resolveBuiltinSkillsSource,
} from './builtin.js'
export type { BuiltinBook, BuiltinSkillId } from './builtin.js'
export { ensureBuiltinSkillBooks } from './seed.js'
export type { SeedBuiltinDeps, SeedBuiltinResult } from './seed.js'
export {
  formatSkillPromptSection,
  isPlainId,
  readSkillFile,
  readSkillText,
  SKILL_EDIT_DIR,
  SKILL_FILE_MAX_BYTES,
  SKILL_READ_DEFAULT_CHARS,
  SKILL_READ_MAX_CHARS,
} from './read.js'
export type {
  SkillReadRequest,
  SkillReadResult,
  SkillTextRequest,
  SkillTextResult,
} from './read.js'
export {
  clearSkillEdit,
  effectiveBookMeta,
  hasSkillEdit,
  readSkillEdit,
  saveSkillEdit,
  SkillEditTooLarge,
} from './edits.js'
export type {
  EffectiveBookMeta,
  SaveSkillEditRequest,
  SaveSkillEditResult,
  SkillEdit,
  SkillEditMeta,
} from './edits.js'
export { MarketRateLimitError } from './http.js'

/**
 * The skill books that ship with the program.
 *
 * Kept as Markdown at `<package root>/skills/<id>/SKILL.md` rather than as
 * string constants: a book is prose, and prose written inside a template
 * literal has to escape every code fence.
 *
 * `tsc` does not copy assets, so the source directory is found by walking up
 * from this module to the package root. The same walk works from `src/…` under
 * vitest and from `dist/plugin-hub/skill-book/…` in a built CLI.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSkillFrontmatterText } from './frontmatter.js'
import { SKILL_EDIT_DIR, SKILL_FILE_MAX_BYTES } from './read.js'
import { SKILL_FILES_MAX } from './types.js'

/**
 * Manifest order IS the prompt-index order, so the two guide books come before
 * the stage books: a stage book squeezed past the 25-book cap would be invisible
 * exactly when the model is told to read it.
 *
 * The `waw-playbook-*` chain books go LAST on purpose. The index lists 25 books
 * (`skill-book/read.ts`), so appending keeps all 20 handbooks visible; the
 * playbooks are read by id from the system prompt's chain router rather than
 * discovered through the index.
 */
export const BUILTIN_SKILL_IDS = [
  'waw-tools',
  'waw-plugins',
  'waw-github-discover',
  'waw-priority-test',
  'waw-plan-frame',
  'waw-design-tree',
  'waw-spec-constitution',
  'waw-spec-specify',
  'waw-spec-clarify',
  'waw-spec-plan',
  'waw-spec-research',
  'waw-spec-data-model',
  'waw-spec-contracts',
  'waw-spec-quickstart',
  'waw-spec-tests',
  'waw-spec-tasks',
  'waw-spec-analyze',
  'waw-spec-implement',
  'waw-spec-checklist',
  'waw-spec-verify',
  'waw-stage-locate',
  'waw-stage-implement',
  'waw-stage-verify',
  // Task-chain playbooks: intent → steps → tools → done-evidence.
  'waw-playbook-onboard',
  'waw-playbook-diagnose',
  'waw-playbook-deliver',
  'waw-playbook-deep-change',
  'waw-playbook-build-spec',
  'waw-playbook-verify-release',
  'waw-playbook-observe',
  'waw-playbook-orchestrate',
  'waw-playbook-preflight-audit',
] as const

export type BuiltinSkillId = (typeof BUILTIN_SKILL_IDS)[number]

export const BUILTIN_SKILL_ID_SET: ReadonlySet<string> = new Set(BUILTIN_SKILL_IDS)

/**
 * Bump when any shipped book changes.
 *
 * Deliberately NOT the package version: `pnpm --filter @waw/tui dev` runs the
 * source tree, and the version is not bumped between edits, so a version-keyed
 * marker would never refresh a book the user already has on disk.
 */
export const BUILTIN_SKILLS_VERSION = 14

/** One shipped book, already read and parsed. */
export interface BuiltinBook {
  id: string
  name: string
  description?: string
  /** SKILL.md, verbatim. */
  text: string
  /** Book-relative paths, SKILL.md first. */
  files: string[]
}

const DEFAULT_SOURCE = Symbol('default-source')
let cachedSource: string | null | undefined

/**
 * `<package root>/skills`, or null when this build has no such directory.
 *
 * Null is a supported outcome (a dist packaged without the assets): seeding is
 * optional, and a missing source must not stop the program from booting.
 */
export function resolveBuiltinSkillsSource(
  importMetaUrl: string | typeof DEFAULT_SOURCE = DEFAULT_SOURCE,
): string | null {
  const override = process.env['WAW_TUI_BUILTIN_SKILLS_DIR']?.trim()
  if (importMetaUrl === DEFAULT_SOURCE && override) return override
  if (importMetaUrl === DEFAULT_SOURCE && cachedSource !== undefined) return cachedSource

  const from = importMetaUrl === DEFAULT_SOURCE ? import.meta.url : importMetaUrl
  const found = walkToPackageRoot(dirname(fileURLToPath(from)))
  if (importMetaUrl !== DEFAULT_SOURCE) return found
  cachedSource = found
  return found
}

function walkToPackageRoot(start: string): string | null {
  let dir = start
  for (let i = 0; i < 6; i += 1) {
    const pkg = join(dir, 'package.json')
    if (existsSync(pkg)) {
      try {
        const parsed = JSON.parse(readFileSync(pkg, 'utf8')) as { name?: unknown }
        if (parsed.name === '@waw/tui') {
          const skills = join(dir, 'skills')
          return existsSync(skills) ? skills : null
        }
      } catch {
        // An unreadable package.json is not this module's problem; keep walking.
      }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * Read every shipped book that is present and valid.
 *
 * A missing or oversized book is skipped rather than thrown: one bad asset must
 * not take the other four (or the boot) with it.
 */
export function readBuiltinBooks(sourceDir: string): BuiltinBook[] {
  const books: BuiltinBook[] = []
  for (const id of BUILTIN_SKILL_IDS) {
    const dir = join(sourceDir, id)
    const main = join(dir, 'SKILL.md')
    try {
      const stat = statSync(main)
      if (!stat.isFile() || stat.size > SKILL_FILE_MAX_BYTES) continue
      const text = readFileSync(main, 'utf8')
      const meta = parseSkillFrontmatterText(text)
      books.push({
        id,
        name: meta?.name?.trim() || id,
        ...(meta?.description?.trim() ? { description: meta.description.trim() } : {}),
        text,
        files: listBookFiles(dir),
      })
    } catch {
      continue
    }
  }
  return books
}

/** Book-relative paths with SKILL.md first, bounded like an installed book. */
function listBookFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (out.length >= SKILL_FILES_MAX) return
      const full = join(current, entry.name)
      // `.edited/` is the user's override, not a shipped book file.
      if (entry.isDirectory() && entry.name === SKILL_EDIT_DIR) continue
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) out.push(relative(dir, full).split(sep).join('/'))
    }
  }
  try {
    walk(dir)
  } catch {
    return ['SKILL.md']
  }
  const main = 'SKILL.md'
  return [main, ...out.filter((f) => f !== main).sort()]
}

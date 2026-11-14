/**
 * Put the shipped skill books on disk and declare them, once per boot.
 *
 * A builtin book is an ordinary installed book in every way the rest of the
 * program cares about: it lives in `<skillsDir>/<id>`, it appears in
 * `plugins.json`, it shows up in the prompt index, `skill::read` opens it, and
 * the user can switch it off in `/plugins`. What makes it builtin is only
 * provenance (`skill.source === 'builtin'`) plus a marker that lets a new
 * version overwrite it.
 *
 * THE THREE RULES THAT KEEP IT FROM BEING ANNOYING
 *
 * 1. A directory without our marker is the USER's book of the same id. Leave it
 *    alone — files and declaration both.
 * 2. Re-asserting a declaration must not touch the off-decision, so this goes
 *    through `ensureDeclaration`, never `upsert`.
 * 3. Nothing here may throw at boot. A missing asset directory, a read-only
 *    skills directory or a corrupt marker costs that book, not the session.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PluginStore } from '../store.js'
import type { PluginServer } from '../types.js'
import {
  BUILTIN_SKILLS_VERSION,
  BUILTIN_SKILL_IDS,
  readBuiltinBooks,
  resolveBuiltinSkillsSource,
  type BuiltinBook,
} from './builtin.js'
import { effectiveBookMeta } from './edits.js'

const MARKER = '.builtin.json'

interface Marker {
  id: string
  version: number
  seededAt: string
}

export interface SeedBuiltinResult {
  /** Books whose files were (re)written this boot. */
  seeded: string[]
  /** Books left alone — user-owned, absent, or unreadable. */
  skipped: string[]
}

export interface SeedBuiltinDeps {
  skillsDir: string
  /** Where declarations go. Without it the files are written but not declared. */
  storePath?: string
  /** Defaults to the packaged `skills/` directory; `null` disables seeding. */
  sourceDir?: string | null
  version?: number
}

/**
 * Seed every shipped book. Synchronous on purpose: `kernelFeed` calls this
 * before anything else is built, and the hub must see the declarations.
 */
export function ensureBuiltinSkillBooks(deps: SeedBuiltinDeps): SeedBuiltinResult {
  const skipped: string[] = []
  const seeded: string[] = []
  if (!deps.skillsDir) return { seeded, skipped: [...BUILTIN_SKILL_IDS] }

  const sourceDir = deps.sourceDir === undefined ? resolveBuiltinSkillsSource() : deps.sourceDir
  const books = sourceDir ? readBuiltinBooks(sourceDir) : []
  if (books.length === 0) return { seeded, skipped: [...BUILTIN_SKILL_IDS] }

  const version = deps.version ?? BUILTIN_SKILLS_VERSION
  let store: PluginStore | undefined
  try {
    if (deps.storePath) store = new PluginStore(deps.storePath)
  } catch {
    store = undefined
  }

  for (const book of books) {
    try {
      const target = join(deps.skillsDir, book.id)
      const markerPath = join(target, MARKER)
      const marker = readMarker(markerPath)

      if (!marker && existsSync(target)) {
        // A book the user installed under the same id: not ours to touch.
        skipped.push(book.id)
        continue
      }
      if (!marker) {
        writeFresh(book, deps.skillsDir, target, version)
        seeded.push(book.id)
      } else if (marker.version !== version) {
        overwrite(book, target, version)
        seeded.push(book.id)
      }
      if (store) {
        store.ensureDeclaration(declarationFor(book, store.get(book.id), version, deps.skillsDir))
      }
    } catch {
      skipped.push(book.id)
    }
  }
  return { seeded, skipped }
}

function readMarker(path: string): Marker | null {
  if (!existsSync(path)) return null
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<Marker>
    if (typeof parsed.version === 'number') {
      return {
        id: String(parsed.id ?? ''),
        version: parsed.version,
        seededAt: String(parsed.seededAt ?? ''),
      }
    }
  } catch {
    // Our own marker, unreadable: force a re-seed rather than mistake the book
    // for a user-owned directory and never refresh it again.
  }
  return { id: '', version: -1, seededAt: '' }
}

/** Fresh install: write into `.incoming`, then rename the whole directory in. */
function writeFresh(book: BuiltinBook, skillsDir: string, target: string, version: number): void {
  const incomingRoot = join(skillsDir, '.incoming')
  const stage = join(incomingRoot, `${book.id}-${randomBytes(4).toString('hex')}`)
  try {
    mkdirSync(stage, { recursive: true })
    writeBookFiles(book, stage)
    writeMarker(join(stage, MARKER), book.id, version)
    mkdirSync(skillsDir, { recursive: true })
    renameSync(stage, target)
  } catch (err) {
    rmSync(stage, { recursive: true, force: true })
    throw err
  } finally {
    try {
      rmSync(incomingRoot, { recursive: true, force: true })
    } catch {
      // Best-effort: a skills dir that is itself not a directory must not turn a
      // skipped book into a thrown one.
    }
  }
}

/** Upgrade: replace each shipped file atomically, marker last. */
function overwrite(book: BuiltinBook, target: string, version: number): void {
  writeBookFiles(book, target)
  writeMarker(join(target, MARKER), book.id, version)
}

function writeBookFiles(book: BuiltinBook, dir: string): void {
  mkdirSync(dir, { recursive: true })
  const files = book.files.length > 0 ? book.files : ['SKILL.md']
  for (const file of files) {
    const dest = join(dir, file)
    const tmp = `${dest}.tmp-${randomBytes(4).toString('hex')}`
    const segments = file.split('/')
    if (segments.length > 1) mkdirSync(join(dir, ...segments.slice(0, -1)), { recursive: true })
    // Our books ship one SKILL.md; the per-file loop keeps a multi-file book
    // (references/) working without a second code path.
    writeFileSync(tmp, file === 'SKILL.md' ? book.text : readExtra(book, file), 'utf8')
    renameSync(tmp, dest)
  }
}

function readExtra(_book: BuiltinBook, file: string): string {
  // Only reached for a multi-file book; the shipped set is single-file, so an
  // unknown file is written empty rather than smuggled from disk.
  return file === 'SKILL.md' ? _book.text : ''
}

function writeMarker(path: string, id: string, version: number): void {
  const marker: Marker = { id, version, seededAt: new Date().toISOString() }
  writeFileSync(path, JSON.stringify(marker, null, 2), 'utf8')
}

function declarationFor(
  book: BuiltinBook,
  current: PluginServer | undefined,
  version: number,
  skillsDir: string,
): PluginServer {
  // The prompt index reads the declaration, not the file, so an edited
  // frontmatter has to be reflected here to reach the model.
  const meta = effectiveBookMeta(skillsDir, book.id, {
    name: book.name,
    ...(book.description ? { description: book.description } : {}),
  })
  // Reuse the original install time so an unchanged book yields an IDENTICAL
  // declaration; otherwise `ensureDeclaration` would rewrite plugins.json on
  // every boot.
  const installedAt = current?.skill?.installedAt ?? new Date().toISOString()
  return {
    id: book.id,
    name: meta.name ?? book.name,
    transport: 'file',
    origin: 'skill',
    skill: {
      source: 'builtin',
      ref: 'waw-tui/builtin',
      version: String(version),
      ...(meta.description ? { description: meta.description } : {}),
      files: book.files.length > 0 ? book.files : ['SKILL.md'],
      installedAt,
    },
  }
}

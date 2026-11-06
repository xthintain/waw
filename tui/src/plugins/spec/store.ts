/**
 * The spec-kit file layout on disk, and the index built from it.
 *
 * Full port of github/spec-kit's artifact conventions:
 *
 * ```text
 * <workspace>/.specify/
 *   memory/constitution.md
 *   templates/*.md
 *   index.json                 ← derived cache for the UI and other clients
 * specs/<NNN>-<slug>/
 *   spec.md  plan.md  research.md  data-model.md  quickstart.md  tasks.md  checklist.md
 *   contracts/
 *   index.json                 ← derived cache, one entry per artifact
 * ```
 *
 * The index is REBUILT FROM DISK on every `spec::index` read rather than trusted:
 * a user editing `tasks.md` by hand, a git checkout, or a write from another run
 * must not leave the model reading a stale table. The JSON files are written for
 * the desktop UI and for anything else that wants the map without parsing
 * Markdown.
 */
import { existsSync, statSync } from 'node:fs'
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { estimateTokens } from '../../agent/context.js'
import { splitSections, type DocSection } from './sections.js'

export const SPECIFY_DIR = '.specify'
export const SPECS_DIR = 'specs'
export const CONSTITUTION_PATH = `${SPECIFY_DIR}/memory/constitution.md`

export const SPEC_STAGES = [
  'specify',
  'clarify',
  'plan',
  'tasks',
  'analyze',
  'implement',
  'verify',
] as const
export type SpecStage = (typeof SPEC_STAGES)[number]

export function isSpecStage(value: unknown): value is SpecStage {
  return typeof value === 'string' && (SPEC_STAGES as readonly string[]).includes(value)
}

export interface ArtifactEntry {
  id: string
  /** Feature-relative path (`plan.md`, `contracts/`). */
  file: string
  title: string
  chars: number
  tokens: number
  /** `null` for a directory artifact: its files are listed instead. */
  sections: DocSection[] | null
  files?: string[]
}

export interface FeatureEntry {
  id: string
  title: string
  stage: SpecStage
  dir: string
  updatedAt: number
  artifacts: ArtifactEntry[]
}

export interface WorkspaceIndex {
  version: 1
  updatedAt: number
  features: Array<Omit<FeatureEntry, 'artifacts'> & { artifactCount: number; tokens: number }>
}

export interface SpecPaths {
  workspaceRoot: string
  specsDir: string
  specifyDir: string
  constitution: string
}

export function specPaths(workspaceRoot: string): SpecPaths {
  return {
    workspaceRoot,
    specsDir: join(workspaceRoot, SPECS_DIR),
    specifyDir: join(workspaceRoot, SPECIFY_DIR),
    constitution: join(workspaceRoot, CONSTITUTION_PATH),
  }
}

/** `NNN-slug`; anything else is not a feature directory and is never read. */
export const FEATURE_ID = /^\d{3}-[a-z0-9][a-z0-9-]*$/
/** Artifact ids name one file (`plan`) or the `contracts` directory. */
export const ARTIFACT_ID = /^[a-z0-9][a-z0-9-]*$/

const KNOWN_ARTIFACT_ORDER = [
  'spec',
  'plan',
  'research',
  'data-model',
  'quickstart',
  'tests',
  'tasks',
  'checklist',
  'verify',
]

function firstHeading(text: string): string | null {
  const match = /^#\s+(.+?)\s*#*\s*$/m.exec(text)
  return match?.[1]?.trim() ?? null
}

async function readArtifact(dir: string, file: string, id: string): Promise<ArtifactEntry | null> {
  const abs = join(dir, file)
  let stat
  try {
    stat = statSync(abs)
  } catch {
    return null
  }
  if (stat.isDirectory()) {
    const files = (await readdir(abs)).sort()
    return { id, file: `${file}/`, title: id, chars: 0, tokens: 0, sections: null, files }
  }
  const text = await readFile(abs, 'utf8')
  return {
    id,
    file,
    title: firstHeading(text)?.replace(/^[^:]+:\s*/, '') ?? id,
    chars: text.length,
    tokens: estimateTokens(text),
    sections: splitSections(text),
  }
}

/** Every artifact the directory actually has, in workflow order. */
export async function scanFeature(dir: string): Promise<ArtifactEntry[]> {
  const entries: ArtifactEntry[] = []
  for (const id of KNOWN_ARTIFACT_ORDER) {
    const found = await readArtifact(dir, `${id}.md`, id)
    if (found) entries.push(found)
  }
  try {
    if (statSync(join(dir, 'contracts')).isDirectory()) {
      const found = await readArtifact(dir, 'contracts', 'contracts')
      if (found) entries.push(found)
    }
  } catch {
    /* no contracts directory is the normal case */
  }
  // Anything else the workflow wrote (a custom checklist, a migration note)
  // still belongs in the index — an unlisted file is invisible to the model.
  for (const name of (await readdir(dir)).sort()) {
    if (!name.endsWith('.md')) continue
    const id = name.slice(0, -3)
    if (KNOWN_ARTIFACT_ORDER.includes(id)) continue
    const found = await readArtifact(dir, name, id)
    if (found) entries.push(found)
  }
  return entries
}

async function readStage(dir: string): Promise<SpecStage> {
  try {
    const raw = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8')) as { stage?: unknown }
    if (isSpecStage(raw.stage)) return raw.stage
  } catch {
    /* no cache yet */
  }
  return 'specify'
}

export async function scanFeatureEntry(specsDir: string, id: string): Promise<FeatureEntry | null> {
  if (!FEATURE_ID.test(id)) return null
  const dir = join(specsDir, id)
  if (!existsSync(dir)) return null
  const artifacts = await scanFeature(dir)
  const spec = artifacts.find((artifact) => artifact.id === 'spec')
  const stat = statSync(dir)
  const entry: FeatureEntry = {
    id,
    title: spec?.title ?? id,
    stage: await readStage(dir),
    dir: `${SPECS_DIR}/${id}`,
    updatedAt: stat.mtimeMs,
    artifacts,
  }
  await writeFeatureIndex(specsDir, entry)
  return entry
}

/** All `NNN-slug` directories, newest last-write first. */
export async function listFeatureIds(specsDir: string): Promise<string[]> {
  if (!existsSync(specsDir)) return []
  const ids = (await readdir(specsDir)).filter((name) => FEATURE_ID.test(name))
  const stamped = await Promise.all(
    ids.map(async (id) => ({ id, at: statSync(join(specsDir, id)).mtimeMs })),
  )
  return stamped.sort((a, b) => b.at - a.at).map((row) => row.id)
}

export async function scanWorkspace(workspaceRoot: string): Promise<WorkspaceIndex> {
  const paths = specPaths(workspaceRoot)
  const ids = await listFeatureIds(paths.specsDir)
  const features: WorkspaceIndex['features'] = []
  for (const id of ids) {
    const entry = await scanFeatureEntry(paths.specsDir, id)
    if (!entry) continue
    features.push({
      id: entry.id,
      title: entry.title,
      stage: entry.stage,
      dir: entry.dir,
      updatedAt: Math.round(entry.updatedAt),
      artifactCount: entry.artifacts.length,
      tokens: entry.artifacts.reduce((sum, artifact) => sum + artifact.tokens, 0),
    })
  }
  const index: WorkspaceIndex = { version: 1, updatedAt: Date.now(), features }
  await writeWorkspaceIndex(paths, index)
  return index
}

export async function writeFeatureIndex(specsDir: string, entry: FeatureEntry): Promise<void> {
  const body = {
    version: 1,
    id: entry.id,
    title: entry.title,
    stage: entry.stage,
    updatedAt: Math.round(entry.updatedAt),
    artifacts: entry.artifacts,
  }
  await writeFile(
    join(specsDir, entry.id, 'index.json'),
    `${JSON.stringify(body, null, 2)}\n`,
    'utf8',
  )
}

export async function writeWorkspaceIndex(paths: SpecPaths, index: WorkspaceIndex): Promise<void> {
  await mkdir(paths.specifyDir, { recursive: true })
  await writeFile(
    join(paths.specifyDir, 'index.json'),
    `${JSON.stringify(index, null, 2)}\n`,
    'utf8',
  )
}

/** Persist the stage a feature has reached; the artifacts themselves are truth for everything else. */
export async function writeStage(specsDir: string, id: string, stage: SpecStage): Promise<void> {
  const entry = await scanFeatureEntry(specsDir, id)
  if (!entry) return
  entry.stage = stage
  await writeFeatureIndex(specsDir, entry)
}

/**
 * Move a feature FORWARD only.
 *
 * Each capability tool names the stage it belongs to, so a spec edit during
 * implement (a correction, a later clarify answer) must not drag the feature
 * back to `specify` and make the panel/plan believe the work restarted.
 */
export async function advanceStage(specsDir: string, id: string, stage: SpecStage): Promise<void> {
  const entry = await scanFeatureEntry(specsDir, id)
  if (!entry) return
  if (SPEC_STAGES.indexOf(stage) <= SPEC_STAGES.indexOf(entry.stage)) return
  entry.stage = stage
  await writeFeatureIndex(specsDir, entry)
}

export function nextFeatureId(existing: string[]): string {
  const max = existing.reduce((top, id) => Math.max(top, Number(id.slice(0, 3))), 0)
  return String(max + 1).padStart(3, '0')
}

/** A directory-safe slug from a human name; Chinese names fall back to `feature`. */
export function featureSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug || 'feature'
}

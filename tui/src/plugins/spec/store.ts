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
import { join } from 'node:path'
import { estimateTokens } from '../../agent/context.js'
import { localSpecIo, type SpecIo } from './io.js'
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

export function specPaths(workspaceRoot: string, joinFn: SpecIo['join'] = join): SpecPaths {
  return {
    workspaceRoot,
    specsDir: joinFn(workspaceRoot, SPECS_DIR),
    specifyDir: joinFn(workspaceRoot, SPECIFY_DIR),
    constitution: joinFn(workspaceRoot, CONSTITUTION_PATH),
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

async function readArtifact(
  dir: string,
  file: string,
  id: string,
  io: SpecIo,
): Promise<ArtifactEntry | null> {
  const abs = io.join(dir, file)
  const st = await io.stat(abs)
  if (!st) return null
  if (st.isDirectory) {
    const files = (await io.readdir(abs)).sort()
    return { id, file: `${file}/`, title: id, chars: 0, tokens: 0, sections: null, files }
  }
  const text = await io.read(abs)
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
export async function scanFeature(dir: string, io: SpecIo = localSpecIo): Promise<ArtifactEntry[]> {
  const entries: ArtifactEntry[] = []
  for (const id of KNOWN_ARTIFACT_ORDER) {
    const found = await readArtifact(dir, `${id}.md`, id, io)
    if (found) entries.push(found)
  }
  const contracts = await io.stat(io.join(dir, 'contracts'))
  if (contracts?.isDirectory) {
    const found = await readArtifact(dir, 'contracts', 'contracts', io)
    if (found) entries.push(found)
  }
  // Anything else the workflow wrote (a custom checklist, a migration note)
  // still belongs in the index — an unlisted file is invisible to the model.
  for (const name of (await io.readdir(dir)).sort()) {
    if (!name.endsWith('.md')) continue
    const id = name.slice(0, -3)
    if (KNOWN_ARTIFACT_ORDER.includes(id)) continue
    const found = await readArtifact(dir, name, id, io)
    if (found) entries.push(found)
  }
  return entries
}

async function readStage(dir: string, io: SpecIo): Promise<SpecStage> {
  try {
    const raw = JSON.parse(await io.read(io.join(dir, 'index.json'))) as { stage?: unknown }
    if (isSpecStage(raw.stage)) return raw.stage
  } catch {
    /* no cache yet */
  }
  return 'specify'
}

export async function scanFeatureEntry(
  specsDir: string,
  id: string,
  io: SpecIo = localSpecIo,
): Promise<FeatureEntry | null> {
  if (!FEATURE_ID.test(id)) return null
  const dir = io.join(specsDir, id)
  const st = await io.stat(dir)
  if (!st) return null
  const artifacts = await scanFeature(dir, io)
  const spec = artifacts.find((artifact) => artifact.id === 'spec')
  const entry: FeatureEntry = {
    id,
    title: spec?.title ?? id,
    stage: await readStage(dir, io),
    dir: `${SPECS_DIR}/${id}`,
    updatedAt: st.mtimeMs,
    artifacts,
  }
  await writeFeatureIndex(specsDir, entry, io)
  return entry
}

/** All `NNN-slug` directories, newest last-write first. */
export async function listFeatureIds(
  specsDir: string,
  io: SpecIo = localSpecIo,
): Promise<string[]> {
  if (!(await io.stat(specsDir))) return []
  const ids = (await io.readdir(specsDir)).filter((name) => FEATURE_ID.test(name))
  const stamped = await Promise.all(
    ids.map(async (id) => ({ id, at: (await io.stat(io.join(specsDir, id)))?.mtimeMs ?? 0 })),
  )
  return stamped.sort((a, b) => b.at - a.at).map((row) => row.id)
}

export async function scanWorkspace(
  workspaceRoot: string,
  io: SpecIo = localSpecIo,
): Promise<WorkspaceIndex> {
  const paths = specPaths(workspaceRoot, io.join)
  const ids = await listFeatureIds(paths.specsDir, io)
  const features: WorkspaceIndex['features'] = []
  for (const id of ids) {
    const entry = await scanFeatureEntry(paths.specsDir, id, io)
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
  await writeWorkspaceIndex(paths, index, io)
  return index
}

export async function writeFeatureIndex(
  specsDir: string,
  entry: FeatureEntry,
  io: SpecIo = localSpecIo,
): Promise<void> {
  const body = {
    version: 1,
    id: entry.id,
    title: entry.title,
    stage: entry.stage,
    updatedAt: Math.round(entry.updatedAt),
    artifacts: entry.artifacts,
  }
  await io.write(io.join(specsDir, entry.id, 'index.json'), `${JSON.stringify(body, null, 2)}\n`)
}

export async function writeWorkspaceIndex(
  paths: SpecPaths,
  index: WorkspaceIndex,
  io: SpecIo = localSpecIo,
): Promise<void> {
  await io.mkdir(paths.specifyDir)
  await io.write(io.join(paths.specifyDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`)
}

/** Persist the stage a feature has reached; the artifacts themselves are truth for everything else. */
export async function writeStage(
  specsDir: string,
  id: string,
  stage: SpecStage,
  io: SpecIo = localSpecIo,
): Promise<void> {
  const entry = await scanFeatureEntry(specsDir, id, io)
  if (!entry) return
  entry.stage = stage
  await writeFeatureIndex(specsDir, entry, io)
}

/**
 * Move a feature FORWARD only.
 *
 * Each capability tool names the stage it belongs to, so a spec edit during
 * implement (a correction, a later clarify answer) must not drag the feature
 * back to `specify` and make the panel/plan believe the work restarted.
 */
export async function advanceStage(
  specsDir: string,
  id: string,
  stage: SpecStage,
  io: SpecIo = localSpecIo,
): Promise<void> {
  const entry = await scanFeatureEntry(specsDir, id, io)
  if (!entry) return
  if (SPEC_STAGES.indexOf(stage) <= SPEC_STAGES.indexOf(entry.stage)) return
  entry.stage = stage
  await writeFeatureIndex(specsDir, entry, io)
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

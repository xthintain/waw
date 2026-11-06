/**
 * Read, write and scaffold spec-kit artifacts.
 *
 * The service is deliberately file-first: every answer is derived from what is
 * on disk right now, so a hand edit, another run, or a checkout cannot make the
 * index lie. The JSON indexes are written for consumers that cannot parse
 * Markdown (the desktop panel); nothing reads them as truth.
 */
import { existsSync, statSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { estimateTokens } from '../../agent/context.js'
import { findSection, sectionText, splitSections, type DocSection } from './sections.js'
import {
  ARTIFACT_ID,
  CONSTITUTION_PATH,
  FEATURE_ID,
  type FeatureEntry,
  type SpecStage,
  type SpecPaths,
  type WorkspaceIndex,
  featureSlug,
  isSpecStage,
  listFeatureIds,
  nextFeatureId,
  scanFeature,
  scanFeatureEntry,
  scanWorkspace,
  specPaths,
  writeFeatureIndex,
  writeStage,
} from './store.js'
import { readTemplate, type TemplateName } from './templates.js'

const READ_DEFAULT_CHARS = 32_000
const READ_MAX_CHARS = 64_000

export interface SpecReadInput {
  feature?: string
  artifact?: string
  section?: string
  offset?: number
  maxChars?: number
}

export interface SpecWriteInput {
  feature?: string
  artifact?: string
  section?: string
  content: string
  mode?: 'replace' | 'append' | 'overwrite'
  stage?: string
}

export interface SpecCreateInput {
  name: string
  description?: string
  stage?: string
}

export type SpecResult<T> = ({ ok: true } & T) | { ok: false; error: string }

export interface SpecService {
  readonly workspaceRoot: string
  index(feature?: string): Promise<SpecResult<{ index: WorkspaceIndex | FeatureEntry }>>
  read(input: SpecReadInput): Promise<SpecResult<SpecReadResult>>
  write(input: SpecWriteInput): Promise<SpecResult<SpecWriteResult>>
  create(input: SpecCreateInput): Promise<SpecResult<{ feature: FeatureEntry }>>
}

export interface SpecReadResult {
  feature?: string
  artifact: string
  section?: string
  text: string
  chars: number
  truncated: boolean
  nextOffset: number | null
  sections: DocSection[]
}

export interface SpecWriteResult {
  feature?: string
  artifact: string
  file: string
  chars: number
  tokens: number
  sections: DocSection[]
}

function readCap(value: unknown): number {
  const n = typeof value === 'number' ? Math.trunc(value) : READ_DEFAULT_CHARS
  if (!Number.isFinite(n) || n <= 0) return READ_DEFAULT_CHARS
  return Math.min(n, READ_MAX_CHARS)
}

function requireFeature(raw: unknown): SpecResult<{ id: string }> {
  const id = String(raw ?? '').trim()
  if (!id) return { ok: false, error: 'feature required（先用 spec::index 看已有 feature id）' }
  if (!FEATURE_ID.test(id))
    return { ok: false, error: `非法的 feature id：${id}（形如 001-my-feature）` }
  return { ok: true, id }
}

function requireArtifact(raw: unknown): SpecResult<{ id: string }> {
  const id = String(raw ?? 'spec').trim() || 'spec'
  if (!ARTIFACT_ID.test(id)) return { ok: false, error: `非法的 artifact id：${id}` }
  return { ok: true, id }
}

function fillSpecTemplate(template: string, id: string, name: string, description: string): string {
  const date = new Date().toISOString().slice(0, 10)
  return template
    .replaceAll('[FEATURE NAME]', name)
    .replaceAll('[###-feature-name]', id)
    .replaceAll('[DATE]', date)
    .replaceAll('<用户描述>', description)
}

/** Prefer the project's editable copy in `.specify/templates`, else the shipped one. */
async function loadTemplate(paths: SpecPaths, name: TemplateName): Promise<string> {
  const local = join(paths.specifyDir, 'templates', `${name}-template.md`)
  if (existsSync(local)) return readFile(local, 'utf8')
  return readTemplate(name) ?? ''
}

async function seedTemplates(paths: SpecPaths): Promise<void> {
  const dir = join(paths.specifyDir, 'templates')
  await mkdir(dir, { recursive: true })
  for (const name of ['spec', 'plan', 'tasks', 'checklist', 'constitution'] as TemplateName[]) {
    const target = join(dir, `${name}-template.md`)
    if (existsSync(target)) continue
    const text = readTemplate(name)
    if (text !== null) await writeFile(target, text, 'utf8')
  }
}

async function seedConstitution(paths: SpecPaths): Promise<void> {
  if (existsSync(paths.constitution)) return
  const text = await loadTemplate(paths, 'constitution')
  await mkdir(dirname(paths.constitution), { recursive: true })
  await writeFile(paths.constitution, text, 'utf8')
}

export function createSpecService(workspaceRoot: string): SpecService {
  const paths = specPaths(workspaceRoot)

  async function featureDir(raw: unknown): Promise<SpecResult<{ id: string; dir: string }>> {
    const id = requireFeature(raw)
    if (!id.ok) return id
    const dir = join(paths.specsDir, id.id)
    if (!existsSync(dir)) {
      const known = await listFeatureIds(paths.specsDir)
      return {
        ok: false,
        error: `feature 不存在：${id.id}${known.length ? `（已有：${known.join(', ')}）` : ''}`,
      }
    }
    return { ok: true, id: id.id, dir }
  }

  async function index(
    feature?: string,
  ): Promise<SpecResult<{ index: WorkspaceIndex | FeatureEntry }>> {
    if (feature !== undefined && feature !== '') {
      const found = await featureDir(feature)
      if (!found.ok) return found
      const entry = await scanFeatureEntry(paths.specsDir, found.id)
      if (!entry) return { ok: false, error: `feature 索引失败：${found.id}` }
      return { ok: true, index: entry }
    }
    return { ok: true, index: await scanWorkspace(workspaceRoot) }
  }

  async function read(input: SpecReadInput): Promise<SpecResult<SpecReadResult>> {
    const artifact = requireArtifact(input.artifact)
    if (!artifact.ok) return artifact

    if (artifact.id === 'constitution') {
      await seedConstitution(paths)
      return readFileAt(paths.constitution, 'constitution', input, undefined)
    }

    const found = await featureDir(input.feature)
    if (!found.ok) return found
    const file = join(found.dir, `${artifact.id}.md`)
    if (!existsSync(file)) {
      const dirFiles = (await readdir(found.dir)).filter((name) => name.endsWith('.md'))
      return {
        ok: false,
        error: `artifact 不存在：${artifact.id}.md（该 feature 已有：${dirFiles.join(', ') || '无'}）`,
      }
    }
    return readFileAt(file, artifact.id, input, found.id)
  }

  async function readFileAt(
    file: string,
    artifact: string,
    input: SpecReadInput,
    feature: string | undefined,
  ): Promise<SpecResult<SpecReadResult>> {
    const text = await readFile(file, 'utf8')
    const sections = splitSections(text)
    const wanted = typeof input.section === 'string' ? input.section.trim() : ''
    const section = wanted ? findSection(sections, wanted) : null
    if (wanted && !section) {
      return {
        ok: false,
        error: `没有这个 section：${wanted}（可用：${sections.map((s) => s.anchor).join(', ')}）`,
      }
    }
    const whole = section ? sectionText(text, section) : text
    const offset = Math.max(0, Math.trunc(input.offset ?? 0))
    const cap = readCap(input.maxChars)
    const slice = whole.slice(offset, offset + cap)
    const truncated = offset + cap < whole.length
    return {
      ok: true,
      ...(feature ? { feature } : {}),
      artifact,
      ...(section ? { section: section.anchor } : {}),
      text: slice,
      chars: whole.length,
      truncated,
      nextOffset: truncated ? offset + cap : null,
      sections,
    }
  }

  async function write(input: SpecWriteInput): Promise<SpecResult<SpecWriteResult>> {
    const artifact = requireArtifact(input.artifact)
    if (!artifact.ok) return artifact
    const content = typeof input.content === 'string' ? input.content : ''
    if (!content.trim()) return { ok: false, error: 'content required' }
    const stage: SpecStage | undefined = isSpecStage(input.stage) ? input.stage : undefined
    if (input.stage !== undefined && !stage) {
      return {
        ok: false,
        error: `stage 必须是 ${['specify', 'clarify', 'plan', 'tasks', 'analyze', 'implement', 'verify'].join('|')}`,
      }
    }

    if (artifact.id === 'constitution') {
      await mkdir(dirname(paths.constitution), { recursive: true })
      await writeFile(paths.constitution, content, 'utf8')
      const text = await readFile(paths.constitution, 'utf8')
      return {
        ok: true,
        artifact: 'constitution',
        file: CONSTITUTION_PATH,
        chars: text.length,
        tokens: estimateTokens(text),
        sections: splitSections(text),
      }
    }

    const found = await featureDir(input.feature)
    if (!found.ok) return found
    const file = join(found.dir, `${artifact.id}.md`)
    const mode = input.mode ?? (existsSync(file) ? 'replace' : 'overwrite')
    const before = existsSync(file) ? await readFile(file, 'utf8') : ''
    let next = content

    if (mode === 'append') {
      next = before ? `${before.replace(/\s*$/, '')}\n\n${content.trim()}\n` : `${content.trim()}\n`
    } else if (mode === 'replace') {
      if (!before) {
        return { ok: false, error: `文件不存在：${artifact.id}.md（首次写入用 mode=overwrite）` }
      }
      const wanted = String(input.section ?? '').trim()
      if (!wanted) {
        return { ok: false, error: 'replace 模式需要 section（要整篇替换用 mode=overwrite）' }
      }
      const sections = splitSections(before)
      const section = findSection(sections, wanted)
      if (!section) {
        return {
          ok: false,
          error: `没有这个 section：${wanted}（可用：${sections.map((s) => s.anchor).join(', ')}）`,
        }
      }
      const lines = before.split('\n')
      // A body written without its heading keeps the heading: the model reads a
      // section by title, and an unheaded replacement would erase the anchor the
      // next reader is told to use.
      const trimmed = content.trim()
      const body = /^##(?!#)\s/.test(trimmed) ? trimmed : `## ${section.title}\n${trimmed}`
      next = [...lines.slice(0, section.start - 1), body, ...lines.slice(section.end)].join('\n')
    }

    await mkdir(found.dir, { recursive: true })
    const normalized = next.endsWith('\n') ? next : `${next}\n`
    await writeFile(file, normalized, 'utf8')
    if (stage) await writeStage(paths.specsDir, found.id, stage)
    await scanWorkspace(workspaceRoot)

    return {
      ok: true,
      feature: found.id,
      artifact: artifact.id,
      file: `${found.id}/${artifact.id}.md`,
      chars: normalized.length,
      tokens: estimateTokens(normalized),
      sections: splitSections(normalized),
    }
  }

  async function create(input: SpecCreateInput): Promise<SpecResult<{ feature: FeatureEntry }>> {
    const name = String(input.name ?? '').trim()
    if (!name) return { ok: false, error: 'name required（feature 的简短名称）' }
    await seedTemplates(paths)
    await seedConstitution(paths)

    const existing = await listFeatureIds(paths.specsDir)
    const id = `${nextFeatureId(existing)}-${featureSlug(name)}`
    const dir = join(paths.specsDir, id)
    await mkdir(dir, { recursive: true })
    const specFile = join(dir, 'spec.md')
    if (existsSync(specFile)) return { ok: false, error: `feature 已存在：${id}` }

    const template = await loadTemplate(paths, 'spec')
    const description = String(input.description ?? name).trim() || name
    await writeFile(specFile, fillSpecTemplate(template, id, name, description), 'utf8')

    const stage: SpecStage = isSpecStage(input.stage) ? input.stage : 'specify'
    const entry: FeatureEntry = {
      id,
      title: name,
      stage,
      dir: `specs/${id}`,
      updatedAt: statSync(dir).mtimeMs,
      artifacts: await scanFeature(dir),
    }
    await writeFeatureIndex(paths.specsDir, entry)
    await scanWorkspace(workspaceRoot)
    return { ok: true, feature: entry }
  }

  return { workspaceRoot, index, read, write, create }
}

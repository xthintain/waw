/**
 * Read, write and scaffold spec-kit artifacts.
 *
 * The service is deliberately file-first: every answer is derived from what is
 * on disk right now, so a hand edit, another run, or a checkout cannot make the
 * index lie. The JSON indexes are written for consumers that cannot parse
 * Markdown (the desktop panel); nothing reads them as truth.
 */
import { resolve } from 'node:path'
import { estimateTokens } from '../../agent/context.js'
import { resolvePathAgainstRoots } from '../../agent/tools/resolve-path.js'
import { withLockFile } from '../session-file.js'
import {
  assertNoSymlinkComponents,
  createLocalSpecIo,
  isLocalSpecIo,
  localSpecIo,
  type SpecIo,
} from './io.js'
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
  advanceStage,
  listFeatureIds,
  nextFeatureId,
  scanFeature,
  scanFeatureEntry,
  scanWorkspace,
  specPaths,
  writeFeatureIndex,
} from './store.js'
import { readTemplate, type TemplateName } from './templates.js'

const READ_DEFAULT_CHARS = 32_000
const READ_MAX_CHARS = 64_000

/** One contract file inside `contracts/`; no separators, no traversal. */
const CONTRACT_FILE = /^[a-z0-9][a-z0-9-]*\.md$/

export interface SpecReadInput {
  feature?: string
  artifact?: string
  /** `contracts` is a directory: name one file inside it. */
  file?: string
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

export interface SpecContractInput {
  feature?: string
  /** File name inside `contracts/`, e.g. `http-api.md`. */
  file: string
  content: string
  mode?: 'append' | 'overwrite'
}

export interface SpecTaskToggleInput {
  feature?: string
  /** Task id from tasks.md, e.g. `T012`. */
  taskId: string
  done?: boolean
}

export interface SpecAnalysisResult {
  feature: string
  stage: string
  artifacts: string[]
  requirements: { fr: number; sc: number; uncovered: string[] }
  tasks: { total: number; open: number; ids: string[] }
  findings: string[]
}

export type SpecResult<T> = ({ ok: true } & T) | { ok: false; error: string }

export interface SpecService {
  readonly workspaceRoot: string
  index(feature?: string): Promise<SpecResult<{ index: WorkspaceIndex | FeatureEntry }>>
  read(input: SpecReadInput): Promise<SpecResult<SpecReadResult>>
  write(input: SpecWriteInput): Promise<SpecResult<SpecWriteResult>>
  create(input: SpecCreateInput): Promise<SpecResult<{ feature: FeatureEntry }>>
  writeContract(input: SpecContractInput): Promise<SpecResult<SpecWriteResult>>
  toggleTask(input: SpecTaskToggleInput): Promise<
    SpecResult<{
      feature: string
      taskId: string
      done: boolean
      total: number
      remaining: number
    }>
  >
  analyze(feature?: string): Promise<SpecResult<SpecAnalysisResult>>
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
async function loadTemplate(paths: SpecPaths, name: TemplateName, io: SpecIo): Promise<string> {
  const local = io.join(paths.specifyDir, 'templates', `${name}-template.md`)
  if (await io.stat(local)) return io.read(local)
  return readTemplate(name) ?? ''
}

async function seedTemplates(paths: SpecPaths, io: SpecIo): Promise<void> {
  const dir = io.join(paths.specifyDir, 'templates')
  await io.mkdir(dir)
  for (const name of ['spec', 'plan', 'tasks', 'checklist', 'constitution'] as TemplateName[]) {
    const target = io.join(dir, `${name}-template.md`)
    if (await io.stat(target)) continue
    const text = readTemplate(name)
    if (text !== null) await io.write(target, text)
  }
}

async function seedConstitution(paths: SpecPaths, io: SpecIo): Promise<void> {
  if (await io.stat(paths.constitution)) return
  const text = await loadTemplate(paths, 'constitution', io)
  await io.mkdir(io.dirname(paths.constitution))
  await io.write(paths.constitution, text)
}

const workspaceQueues = new Map<string, Promise<unknown>>()

function normalizeWorkspaceKey(workspaceRoot: string): string {
  const abs = resolve(workspaceRoot)
  if (process.platform === 'win32') {
    let normalized = abs.replace(/\//g, '\\').toLowerCase()
    while (normalized.length > 3 && normalized.endsWith('\\')) {
      normalized = normalized.slice(0, -1)
    }
    return normalized
  }
  return abs
}

function withWorkspaceQueue<T>(workspaceRoot: string, fn: () => Promise<T>): Promise<T> {
  const key = normalizeWorkspaceKey(workspaceRoot)
  const prev = workspaceQueues.get(key) ?? Promise.resolve()
  const run = prev.catch(() => {}).then(fn)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  workspaceQueues.set(key, tail)
  void tail.finally(() => {
    if (workspaceQueues.get(key) === tail) workspaceQueues.delete(key)
  })
  return run
}

export function createSpecService(workspaceRoot: string, rawIo?: SpecIo): SpecService {
  const io = rawIo === undefined || rawIo === localSpecIo ? createLocalSpecIo(workspaceRoot) : rawIo
  const isLocal = isLocalSpecIo(io)
  const paths = specPaths(workspaceRoot, io.join)

  async function withSpecLock<T>(fn: () => Promise<T>): Promise<T> {
    if (!isLocal) return fn()
    return withWorkspaceQueue(workspaceRoot, async () => {
      const fenced = resolvePathAgainstRoots(workspaceRoot, '.specify/spec.lock')
      if (!fenced.ok) throw new Error(fenced.reason)
      await assertNoSymlinkComponents(workspaceRoot, fenced.path)
      return withLockFile(fenced.path, fn)
    })
  }

  async function featureDir(raw: unknown): Promise<SpecResult<{ id: string; dir: string }>> {
    const id = requireFeature(raw)
    if (!id.ok) return id
    const dir = io.join(paths.specsDir, id.id)
    if (!(await io.stat(dir))) {
      const known = await listFeatureIds(paths.specsDir, io)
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
      const entry = await scanFeatureEntry(paths.specsDir, found.id, io)
      if (!entry) return { ok: false, error: `feature 索引失败：${found.id}` }
      return { ok: true, index: entry }
    }
    return { ok: true, index: await scanWorkspace(workspaceRoot, io) }
  }

  async function read(input: SpecReadInput): Promise<SpecResult<SpecReadResult>> {
    const artifact = requireArtifact(input.artifact)
    if (!artifact.ok) return artifact

    if (artifact.id === 'constitution') {
      await seedConstitution(paths, io)
      return readFileAt(paths.constitution, 'constitution', input, undefined)
    }

    if (artifact.id === 'contracts') {
      const found = await featureDir(input.feature)
      if (!found.ok) return found
      const dir = io.join(found.dir, 'contracts')
      if (!(await io.stat(dir))) {
        return { ok: false, error: 'contracts 目录不存在（先用 spec::contracts 写一个契约）' }
      }
      const file = String(input.file ?? '').trim()
      if (!file) {
        const files = (await io.readdir(dir)).sort()
        const text = files.length ? files.map((name) => `- ${name}`).join('\n') : '(空目录)'
        return {
          ok: true,
          feature: found.id,
          artifact: 'contracts',
          text,
          chars: text.length,
          truncated: false,
          nextOffset: null,
          sections: [],
        }
      }
      if (!CONTRACT_FILE.test(file)) {
        return { ok: false, error: `非法的契约文件：${file}（形如 <name>.md）` }
      }
      const target = io.join(dir, file)
      if (!(await io.stat(target))) {
        const files = (await io.readdir(dir)).sort()
        return {
          ok: false,
          error: `契约不存在：${file}（该 feature 已有：${files.join(', ') || '无'}）`,
        }
      }
      return readFileAt(target, 'contracts', input, found.id)
    }

    const found = await featureDir(input.feature)
    if (!found.ok) return found
    const file = io.join(found.dir, `${artifact.id}.md`)
    if (!(await io.stat(file))) {
      const dirFiles = (await io.readdir(found.dir)).filter((name) => name.endsWith('.md'))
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
    const text = await io.read(file)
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
      await io.mkdir(io.dirname(paths.constitution))
      await io.write(paths.constitution, content)
      const text = await io.read(paths.constitution)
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
    const file = io.join(found.dir, `${artifact.id}.md`)
    const exists = Boolean(await io.stat(file))
    const mode = input.mode ?? (exists ? 'replace' : 'overwrite')
    const before = exists ? await io.read(file) : ''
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

    await io.mkdir(found.dir)
    const normalized = next.endsWith('\n') ? next : `${next}\n`
    await io.write(file, normalized)
    if (stage) await advanceStage(paths.specsDir, found.id, stage, io)
    await scanWorkspace(workspaceRoot, io)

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
    await seedTemplates(paths, io)
    await seedConstitution(paths, io)

    const existing = await listFeatureIds(paths.specsDir, io)
    const id = `${nextFeatureId(existing)}-${featureSlug(name)}`
    const dir = io.join(paths.specsDir, id)
    await io.mkdir(dir)
    const specFile = io.join(dir, 'spec.md')
    if (await io.stat(specFile)) return { ok: false, error: `feature 已存在：${id}` }

    const template = await loadTemplate(paths, 'spec', io)
    const description = String(input.description ?? name).trim() || name
    await io.write(specFile, fillSpecTemplate(template, id, name, description))

    const stage: SpecStage = isSpecStage(input.stage) ? input.stage : 'specify'
    const entry: FeatureEntry = {
      id,
      title: name,
      stage,
      dir: `specs/${id}`,
      updatedAt: (await io.stat(dir))?.mtimeMs ?? Date.now(),
      artifacts: await scanFeature(dir, io),
    }
    await writeFeatureIndex(paths.specsDir, entry, io)
    await scanWorkspace(workspaceRoot, io)
    return { ok: true, feature: entry }
  }

  async function writeContract(input: SpecContractInput): Promise<SpecResult<SpecWriteResult>> {
    const file = String(input.file ?? '').trim()
    if (!CONTRACT_FILE.test(file)) {
      return { ok: false, error: `非法的契约文件：${file}（形如 <name>.md）` }
    }
    const content = typeof input.content === 'string' ? input.content : ''
    if (!content.trim()) return { ok: false, error: 'content required' }
    const found = await featureDir(input.feature)
    if (!found.ok) return found
    const dir = io.join(found.dir, 'contracts')
    await io.mkdir(dir)
    const target = io.join(dir, file)
    const before = (await io.stat(target)) ? await io.read(target) : ''
    const mode = input.mode ?? 'overwrite'
    const next =
      mode === 'append'
        ? before
          ? `${before.replace(/\s*$/, '')}\n\n${content.trim()}\n`
          : `${content.trim()}\n`
        : content
    const normalized = next.endsWith('\n') ? next : `${next}\n`
    await io.write(target, normalized)
    await advanceStage(paths.specsDir, found.id, 'plan', io)
    await scanWorkspace(workspaceRoot, io)
    return {
      ok: true,
      feature: found.id,
      artifact: 'contracts',
      file: `${found.id}/contracts/${file}`,
      chars: normalized.length,
      tokens: estimateTokens(normalized),
      sections: splitSections(normalized),
    }
  }

  async function toggleTask(input: SpecTaskToggleInput): Promise<
    SpecResult<{
      feature: string
      taskId: string
      done: boolean
      total: number
      remaining: number
    }>
  > {
    const taskId = String(input.taskId ?? '')
      .trim()
      .toUpperCase()
    if (!/^T\d{3,}$/.test(taskId)) {
      return { ok: false, error: `非法的任务 id：${taskId}（形如 T012）` }
    }
    const found = await featureDir(input.feature)
    if (!found.ok) return found
    const file = io.join(found.dir, 'tasks.md')
    if (!(await io.stat(file))) {
      return { ok: false, error: 'tasks.md 不存在（先用 spec::tasks 写任务清单）' }
    }
    const text = await io.read(file)
    const lines = text.split('\n')
    const row = new RegExp(`^\\s*- \\[( |x|X)\\]\\s+${taskId}\\b`)
    const at = lines.findIndex((line) => row.test(line))
    if (at < 0) {
      const ids = [...text.matchAll(/^\s*- \[(?: |x|X)\]\s+(T\d+)\b/gm)].map((match) => match[1])
      return {
        ok: false,
        error: `tasks.md 里没有任务 ${taskId}${ids.length ? `（已有：${ids.join(', ')}）` : ''}`,
      }
    }
    const done = input.done !== false
    lines[at] = lines[at]!.replace(/\[( |x|X)\]/, done ? '[x]' : '[ ]')
    const next = lines.join('\n')
    await io.write(file, next)
    await advanceStage(paths.specsDir, found.id, 'implement', io)
    await scanWorkspace(workspaceRoot, io)
    const total = next.match(/^\s*- \[(?: |x|X)\]\s+T\d+\b/gm)?.length ?? 0
    const remaining = next.match(/^\s*- \[ \]\s+T\d+\b/gm)?.length ?? 0
    return { ok: true, feature: found.id, taskId, done, total, remaining }
  }

  async function analyze(feature?: string): Promise<SpecResult<SpecAnalysisResult>> {
    const found = await featureDir(feature)
    if (!found.ok) return found
    const entry = await scanFeatureEntry(paths.specsDir, found.id, io)
    if (!entry) return { ok: false, error: `feature 索引失败：${found.id}` }
    const readIf = async (name: string): Promise<string> => {
      const file = io.join(found.dir, name)
      return (await io.stat(file)) ? io.read(file) : ''
    }
    const spec = await readIf('spec.md')
    const plan = await readIf('plan.md')
    const tasks = await readIf('tasks.md')
    const requirements = [
      ...new Set([...spec.matchAll(/\b(?:FR|SC)-\d{3}\b/g)].map((match) => match[0])),
    ]
    const uncovered = requirements.filter((id) => !tasks.includes(id))
    const ids = [...tasks.matchAll(/^\s*- \[(?: |x|X)\]\s+(T\d+)\b/gm)].map((match) => match[1]!)
    const open = tasks.match(/^\s*- \[ \]\s+T\d+\b/gm)?.length ?? 0
    const findings: string[] = []
    if (!spec) findings.push('缺少 spec.md')
    if (!plan) findings.push('缺少 plan.md')
    if (!tasks) findings.push('缺少 tasks.md')
    if (uncovered.length) findings.push(`未被任务覆盖的需求：${uncovered.join(', ')}`)
    if (open) findings.push(`还有 ${open} 个未完成任务`)
    return {
      ok: true,
      feature: found.id,
      stage: entry.stage,
      artifacts: entry.artifacts.map((artifact) => artifact.id),
      requirements: {
        fr: requirements.filter((id) => id.startsWith('FR-')).length,
        sc: requirements.filter((id) => id.startsWith('SC-')).length,
        uncovered,
      },
      tasks: { total: ids.length, open, ids },
      findings,
    }
  }

  return {
    workspaceRoot,
    index: (feature) => withSpecLock(() => index(feature)),
    read: (input) => withSpecLock(() => read(input)),
    write: (input) => withSpecLock(() => write(input)),
    create: (input) => withSpecLock(() => create(input)),
    writeContract: (input) => withSpecLock(() => writeContract(input)),
    toggleTask: (input) => withSpecLock(() => toggleTask(input)),
    analyze: (feature) => withSpecLock(() => analyze(feature)),
  }
}

/**
 * Workflow templates on disk, under the program's config directory (`workflows/`).
 *
 * The web agent keeps templates in Postgres per user; a single-user program keeps
 * them as JSON files, which is also what lets a template be edited, diffed or
 * copied by hand. The STORED SHAPE is the web's (id / name / description / prompt
 * / resources / timestamps) so a template file moves between the two runtimes.
 *
 * The id is generated here and restricted to `[A-Za-z0-9_-]{1,64}`: it becomes a
 * file name, so anything else is refused rather than sanitised into something the
 * caller did not ask for.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BUILTIN_TEMPLATES,
  type BuiltinWorkflowTemplate,
} from './builtin-templates.js'
import type { WorkflowPrompt, WorkflowResources } from './types.js'

export interface WorkflowTemplate {
  id: string
  name: string
  description: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
  createdAt: string
  updatedAt: string
  /** Merged from the program's built-ins rather than read from a file. */
  builtin?: boolean
}

export interface TemplateCreateInput {
  name: string
  description?: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
}

export interface TemplateUpdateInput {
  name?: string
  description?: string
  prompt?: WorkflowPrompt
  resources?: WorkflowResources
}

const TEMPLATE_ID = /^[a-zA-Z0-9_-]{1,64}$/

export function isTemplateId(id: unknown): id is string {
  return typeof id === 'string' && TEMPLATE_ID.test(id)
}

/** 12 hex chars — short enough to type, unique enough for one user's library. */
export function newTemplateId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12)
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export class WorkflowTemplateStore {
  private readonly dir: string
  private readonly builtins: readonly BuiltinWorkflowTemplate[]

  constructor(
    configDir: string,
    builtins: readonly BuiltinWorkflowTemplate[] = BUILTIN_TEMPLATES,
  ) {
    this.dir = join(configDir, 'workflows')
    this.builtins = builtins
  }

  private builtinOf(id: string): WorkflowTemplate | null {
    return this.builtins.find((template) => template.id === id) ?? null
  }

  async get(id: string): Promise<WorkflowTemplate | null> {
    if (!isTemplateId(id)) return null
    try {
      return parseTemplate(JSON.parse(await readFile(this.pathOf(id), 'utf8')))
    } catch {
      return this.builtinOf(id)
    }
  }

  async list(): Promise<WorkflowTemplate[]> {
    let files: string[]
    try {
      files = (await readdir(this.dir)).filter((f) => f.endsWith('.json'))
    } catch {
      files = []
    }
    const out: WorkflowTemplate[] = []
    const shadowed = new Set<string>()
    for (const file of files) {
      const id = file.replace(/\.json$/, '')
      const t = await this.get(id)
      if (t) {
        out.push(t)
        shadowed.add(id)
      }
    }
    // A stored file shadows the built-in of the same id; deleting it restores
    // the built-in without the store ever writing a seed back to disk.
    for (const template of this.builtins) {
      if (!shadowed.has(template.id)) out.push({ ...template })
    }
    return out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
  }

  async create(input: TemplateCreateInput): Promise<WorkflowTemplate> {
    const now = new Date().toISOString()
    const t: WorkflowTemplate = {
      id: newTemplateId(),
      name: input.name,
      description: input.description ?? '',
      prompt: input.prompt,
      ...(input.resources ? { resources: input.resources } : {}),
      createdAt: now,
      updatedAt: now,
    }
    await this.write(t)
    return t
  }

  /** `null` when the template does not exist; the caller reports that. */
  async update(id: string, patch: TemplateUpdateInput): Promise<WorkflowTemplate | null> {
    const existing = await this.get(id)
    if (!existing) return null
    // Editing a built-in materialises it as a user file (a shadow). The stored
    // copy is a normal template from then on: the builtin flag is not persisted.
    const base = { ...existing }
    delete base.builtin
    const next: WorkflowTemplate = {
      ...base,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
      ...(patch.resources !== undefined ? { resources: patch.resources } : {}),
      updatedAt: new Date().toISOString(),
    }
    await this.write(next)
    return next
  }

  private pathOf(id: string): string {
    return join(this.dir, `${id}.json`)
  }

  private async write(t: WorkflowTemplate): Promise<void> {
    if (!isTemplateId(t.id)) throw new Error(`invalid template id: ${t.id}`)
    await mkdir(this.dir, { recursive: true })
    await writeFile(this.pathOf(t.id), JSON.stringify(t, null, 2), 'utf8')
  }
}

/**
 * A file that parses but is not a template is treated as absent rather than
 * half-loaded — a graph field of the wrong shape would fail much later, in the
 * runner, where the cause is no longer visible.
 */
function parseTemplate(parsed: unknown): WorkflowTemplate | null {
  if (!isPlainObject(parsed)) return null
  if (!isTemplateId(parsed.id)) return null
  if (typeof parsed.name !== 'string' || !isPlainObject(parsed.prompt)) return null
  const resources = isPlainObject(parsed.resources)
    ? (parsed.resources as WorkflowResources)
    : undefined
  return {
    id: parsed.id,
    name: parsed.name,
    description: typeof parsed.description === 'string' ? parsed.description : '',
    prompt: parsed.prompt as WorkflowPrompt,
    ...(resources ? { resources } : {}),
    createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
  }
}

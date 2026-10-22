import { Injectable, Optional } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import type {
  CreateWorkflowTemplateRequest,
  UpdateWorkflowTemplateRequest,
  WorkflowPrompt,
  WorkflowResources,
  WorkflowTemplate,
} from '@desktop/shared-types'
import { Prisma } from '@desktop/host/generated/prisma-agent-client'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import { validateWorkflowPrompt } from '../graph/validate'
import { BadRequest } from '../runner/workflow-runner.service'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('workflow-template', 'workflow', 'basic')

interface MemTemplate {
  id: string
  userId: string
  name: string
  description: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
  createdAt: string
  updatedAt: string
}

@Injectable()
export class WorkflowTemplateService {
  private readonly mem = new Map<string, MemTemplate>()

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async list(userId: string): Promise<WorkflowTemplate[]> {
    const startedAt = Date.now()
    try {
      let rows: WorkflowTemplate[]
      if (this.prisma) {
        const dbRows = await this.prisma.wawWorkflowTemplate.findMany({
          where: { userId },
          orderBy: { updatedAt: 'desc' },
        })
        rows = dbRows.map(rowToDto)
      } else {
        rows = [...this.mem.values()]
          .filter((t) => t.userId === userId)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map(memToDto)
      }
      log.debug(
        { userId, count: rows.length, ms: Date.now() - startedAt },
        'workflow templates list',
      )
      return rows
    } catch (err) {
      log.error(
        { userId, err: err instanceof Error ? err.message : String(err) },
        'workflow templates list failed',
      )
      throw err
    }
  }

  async get(userId: string, id: string): Promise<WorkflowTemplate | null> {
    try {
      if (this.prisma) {
        const row = await this.prisma.wawWorkflowTemplate.findFirst({ where: { id, userId } })
        return row ? rowToDto(row) : null
      }
      const t = this.mem.get(id)
      return t && t.userId === userId ? memToDto(t) : null
    } catch (err) {
      log.error(
        { userId, id, err: err instanceof Error ? err.message : String(err) },
        'workflow template get failed',
      )
      throw err
    }
  }

  async create(userId: string, body: CreateWorkflowTemplateRequest): Promise<WorkflowTemplate> {
    const startedAt = Date.now()
    log.info({ userId, name: String(body.name ?? '').trim() }, 'workflow template create start')
    try {
      const name = String(body.name ?? '').trim()
      if (!name) throw new BadRequest('name is required')
      const validated = validateWorkflowPrompt(body.prompt)
      if (!validated.ok) throw new BadRequest(validated.errors?.join('; ') ?? 'invalid prompt')

      const now = new Date().toISOString()
      if (this.prisma) {
        const row = await this.prisma.wawWorkflowTemplate.create({
          data: {
            userId,
            name,
            description: String(body.description ?? '').trim(),
            promptJson: body.prompt as unknown as Prisma.InputJsonValue,
            resources: body.resources
              ? (body.resources as unknown as Prisma.InputJsonValue)
              : undefined,
          },
        })
        const dto = rowToDto(row)
        log.info({ userId, id: dto.id, ms: Date.now() - startedAt }, 'workflow template created')
        return dto
      }

      const id = randomUUID()
      const t: MemTemplate = {
        id,
        userId,
        name,
        description: String(body.description ?? '').trim(),
        prompt: body.prompt,
        resources: body.resources,
        createdAt: now,
        updatedAt: now,
      }
      this.mem.set(id, t)
      log.info({ userId, id, ms: Date.now() - startedAt }, 'workflow template created')
      return memToDto(t)
    } catch (err) {
      log.error(
        { userId, err: err instanceof Error ? err.message : String(err) },
        'workflow template create failed',
      )
      throw err
    }
  }

  async update(
    userId: string,
    id: string,
    body: UpdateWorkflowTemplateRequest,
  ): Promise<WorkflowTemplate | null> {
    const startedAt = Date.now()
    log.info({ userId, id }, 'workflow template update start')
    try {
      if (body.prompt) {
        const validated = validateWorkflowPrompt(body.prompt)
        if (!validated.ok) throw new BadRequest(validated.errors?.join('; ') ?? 'invalid prompt')
      }

      if (this.prisma) {
        const existing = await this.prisma.wawWorkflowTemplate.findFirst({ where: { id, userId } })
        if (!existing) return null
        const row = await this.prisma.wawWorkflowTemplate.update({
          where: { id },
          data: {
            name: body.name !== undefined ? String(body.name).trim() : undefined,
            description:
              body.description !== undefined ? String(body.description).trim() : undefined,
            promptJson: body.prompt ? (body.prompt as unknown as Prisma.InputJsonValue) : undefined,
            resources: body.resources
              ? (body.resources as unknown as Prisma.InputJsonValue)
              : undefined,
          },
        })
        const dto = rowToDto(row)
        log.debug({ userId, id, ms: Date.now() - startedAt }, 'workflow template updated')
        return dto
      }

      const t = this.mem.get(id)
      if (!t || t.userId !== userId) return null
      if (body.name !== undefined) t.name = String(body.name).trim()
      if (body.description !== undefined) t.description = String(body.description).trim()
      if (body.prompt) t.prompt = body.prompt
      if (body.resources !== undefined) t.resources = body.resources
      t.updatedAt = new Date().toISOString()
      log.debug({ userId, id, ms: Date.now() - startedAt }, 'workflow template updated')
      return memToDto(t)
    } catch (err) {
      log.error(
        { userId, id, err: err instanceof Error ? err.message : String(err) },
        'workflow template update failed',
      )
      throw err
    }
  }

  async remove(userId: string, id: string): Promise<boolean> {
    try {
      if (this.prisma) {
        const r = await this.prisma.wawWorkflowTemplate.deleteMany({ where: { id, userId } })
        log.debug({ userId, id, deleted: r.count > 0 }, 'workflow template removed')
        return r.count > 0
      }
      const t = this.mem.get(id)
      if (!t || t.userId !== userId) return false
      this.mem.delete(id)
      log.debug({ userId, id }, 'workflow template removed')
      return true
    } catch (err) {
      log.error(
        { userId, id, err: err instanceof Error ? err.message : String(err) },
        'workflow template remove failed',
      )
      throw err
    }
  }
}

function memToDto(t: MemTemplate): WorkflowTemplate {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    prompt: t.prompt,
    resources: t.resources,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  }
}

function rowToDto(row: {
  id: string
  name: string
  description: string
  promptJson: unknown
  resources: unknown
  createdAt: Date
  updatedAt: Date
}): WorkflowTemplate {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    prompt: row.promptJson as WorkflowPrompt,
    resources: (row.resources as WorkflowResources | null) ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

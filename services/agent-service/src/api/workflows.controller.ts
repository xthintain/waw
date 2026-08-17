import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  BadRequestException,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import type {
  CreateWorkflowRunRequest,
  CreateWorkflowTemplateRequest,
  LaunchWorkflowTemplateResult,
  Session,
  SessionMessage,
  UpdateWorkflowTemplateRequest,
  ValidateWorkflowRequest,
  ValidateWorkflowResult,
  WorkflowObjectInfo,
  WorkflowRunDetail,
  WorkflowRunSummary,
  WorkflowTemplate,
} from '@waw/shared-types'
import type { ConversationMemory } from '../business/conversation-memory'
import { PrismaConversationMemory } from '../business/session/prisma-conversation-memory'
import type { SessionRecord, SessionStore } from '../business/session-store'
import { BadRequest, WorkflowRunnerService } from '../workflow/runner/workflow-runner.service'
import { WorkflowTemplateService } from '../workflow/templates/workflow-template.service'
import { getNodeDefinition, listNodeDefinitions } from '../workflow/nodes/catalog'
import { toObjectInfoEntry } from '../workflow/nodes/comfy-schema'
import { extractFillSlots } from '../workflow/graph/fill-slots'

@Controller('workflows')
export class WorkflowsController {
  constructor(
    @Inject(WorkflowRunnerService) private readonly runner: WorkflowRunnerService,
    @Inject(WorkflowTemplateService) private readonly templates: WorkflowTemplateService,
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Inject('ConversationMemory') private readonly memory: ConversationMemory,
  ) {}

  @Post('validate')
  @HttpCode(200)
  validate(@Body() body: ValidateWorkflowRequest): ValidateWorkflowResult {
    return this.runner.validate(body ?? { prompt: {} })
  }

  @Get('object_info')
  objectInfo(): WorkflowObjectInfo {
    const out: WorkflowObjectInfo = {}
    for (const def of listNodeDefinitions()) {
      out[def.class_type] = toObjectInfoEntry(def)
    }
    return out
  }

  @Get('object_info/:classType')
  objectInfoOne(@Param('classType') classType: string): Record<string, unknown> {
    const def = getNodeDefinition(classType)
    if (!def) throw new NotFoundException(`unknown class_type: ${classType}`)
    return toObjectInfoEntry(def)
  }

  @Post('runs')
  async createRun(
    @Req() req: FastifyRequest,
    @Body() body: CreateWorkflowRunRequest,
  ): Promise<WorkflowRunSummary> {
    try {
      return await this.runner.createRun(req.user!.sub, body)
    } catch (err) {
      if (err instanceof BadRequest) throw new BadRequestException(err.message)
      throw err
    }
  }

  @Get('runs')
  async listRuns(
    @Req() req: FastifyRequest,
    @Query('limit') limitRaw?: string,
    @Query('sessionId') sessionId?: string,
  ): Promise<WorkflowRunSummary[]> {
    const limit = limitRaw ? Number(limitRaw) : undefined
    return this.runner.listRuns(req.user!.sub, {
      limit: Number.isFinite(limit) ? limit : undefined,
      sessionId: typeof sessionId === 'string' ? sessionId : undefined,
    })
  }

  @Get('runs/:id')
  async getRun(@Req() req: FastifyRequest, @Param('id') id: string): Promise<WorkflowRunSummary> {
    const run = await this.runner.getRun(req.user!.sub, id)
    if (!run) throw new NotFoundException('workflow run not found')
    return run
  }

  @Get('runs/:id/detail')
  async getRunDetail(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<WorkflowRunDetail> {
    const userId = req.user!.sub
    const run = await this.runner.getRun(userId, id)
    if (!run) throw new NotFoundException('workflow run not found')

    if (this.memory instanceof PrismaConversationMemory) {
      await this.memory.hydrate(run.sessionId, userId)
    }
    const session = await this.sessions.get(userId, run.sessionId)
    const messages: SessionMessage[] = this.memory.getUiMessages(run.sessionId, userId)
    const prompt = (await this.runner.getRunPrompt(userId, id)) ?? {}
    return {
      run,
      prompt,
      sessionTitle: session?.title,
      messages,
    }
  }

  @Post('runs/:id/cancel')
  async cancelRun(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<WorkflowRunSummary> {
    const run = await this.runner.cancelRun(req.user!.sub, id)
    if (!run) throw new NotFoundException('workflow run not found')
    return run
  }

  @Get('templates')
  listTemplates(@Req() req: FastifyRequest): Promise<WorkflowTemplate[]> {
    return this.templates.list(req.user!.sub)
  }

  @Post('templates')
  async createTemplate(
    @Req() req: FastifyRequest,
    @Body() body: CreateWorkflowTemplateRequest,
  ): Promise<WorkflowTemplate> {
    try {
      return await this.templates.create(req.user!.sub, body)
    } catch (err) {
      if (err instanceof BadRequest) throw new BadRequestException(err.message)
      throw err
    }
  }

  @Post('templates/:id/launch')
  async launchTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<LaunchWorkflowTemplateResult> {
    const userId = req.user!.sub
    const template = await this.templates.get(userId, id)
    if (!template) throw new NotFoundException('workflow template not found')

    const title = template.name.trim().slice(0, 80) || '工作流'
    let session = await this.sessions.create(userId, title)
    if (!this.sessions.updateSessionMeta) {
      throw new BadRequestException('session meta update not supported')
    }
    const updated = await this.sessions.updateSessionMeta(userId, session.id, {
      boundWorkflowTemplateId: template.id,
    })
    if (updated) session = updated

    return {
      session: toSessionDto(session),
      template,
      fillSlots: extractFillSlots(template.prompt),
    }
  }

  @Get('templates/:id')
  async getTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<WorkflowTemplate> {
    const t = await this.templates.get(req.user!.sub, id)
    if (!t) throw new NotFoundException('workflow template not found')
    return t
  }

  @Patch('templates/:id')
  async updateTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: UpdateWorkflowTemplateRequest,
  ): Promise<WorkflowTemplate> {
    try {
      const t = await this.templates.update(req.user!.sub, id, body)
      if (!t) throw new NotFoundException('workflow template not found')
      return t
    } catch (err) {
      if (err instanceof BadRequest) throw new BadRequestException(err.message)
      throw err
    }
  }

  @Delete('templates/:id')
  @HttpCode(204)
  async deleteTemplate(@Req() req: FastifyRequest, @Param('id') id: string): Promise<void> {
    const ok = await this.templates.remove(req.user!.sub, id)
    if (!ok) throw new NotFoundException('workflow template not found')
  }
}

function toSessionDto(rec: SessionRecord): Session {
  return {
    id: rec.id,
    userId: rec.userId,
    title: rec.title,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    archived: rec.archived || undefined,
    activeModelId: rec.activeModelId,
    reasoningEffort: rec.reasoningEffort,
    gitBranch: rec.gitBranch,
    gitRemote: rec.gitRemote,
    boundWorkflowTemplateId: rec.boundWorkflowTemplateId,
    remoteTargetId: rec.remoteTargetId,
  }
}

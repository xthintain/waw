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
  Req,
  BadRequestException,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import type {
  CreateWorkflowRunRequest,
  CreateWorkflowTemplateRequest,
  UpdateWorkflowTemplateRequest,
  ValidateWorkflowRequest,
  ValidateWorkflowResult,
  WorkflowObjectInfo,
  WorkflowRunSummary,
  WorkflowTemplate,
} from '@waw/shared-types'
import { BadRequest, WorkflowRunnerService } from '../workflow/runner/workflow-runner.service'
import { WorkflowTemplateService } from '../workflow/templates/workflow-template.service'
import { getNodeDefinition, listNodeDefinitions } from '../workflow/nodes/catalog'
import { toObjectInfoEntry } from '../workflow/nodes/comfy-schema'

@Controller('workflows')
export class WorkflowsController {
  constructor(
    @Inject(WorkflowRunnerService) private readonly runner: WorkflowRunnerService,
    @Inject(WorkflowTemplateService) private readonly templates: WorkflowTemplateService,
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

  @Get('runs/:id')
  async getRun(@Req() req: FastifyRequest, @Param('id') id: string): Promise<WorkflowRunSummary> {
    const run = await this.runner.getRun(req.user!.sub, id)
    if (!run) throw new NotFoundException('workflow run not found')
    return run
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

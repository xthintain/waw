// 会话目录 HTTP：列表 / 新建 / 归档 / 删除 / 元数据更新 / 上下文统计。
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
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import type { Session, SessionSchedule, UpdateSessionRequest } from '@waw/shared-types'
import { SchedulerService, type SchedulerJob } from '../business/scheduler/scheduler.service'
import type { ConversationMemory } from '../business/conversation-memory'
import type { SessionRecord, SessionStore } from '../business/session-store'
import { computeContextDisplayStats } from '../business/context/context-compressor'
import { LlmHubService } from '../business/llm-hub/llm-hub.service'
import { PrismaConversationMemory } from '../business/session/prisma-conversation-memory'
import { WorkspaceProjectsStore } from '../business/workspaces/workspace-projects.store'
import { bootstrapDefaultWorkspace } from '../business/workspaces/bootstrap-default-workspace'
import { multiWorkspaceEnabled } from '../business/workspaces/resolve-execution-roots'
import { WorkspaceSettingsService } from '../business/settings/workspace-settings.service'
import { AgentGateway } from './agent.gateway'
import { SessionRunService } from '../business/session/session-run.service'
import { layerLogger } from '../shared/logger'

const log = layerLogger('sessions-controller', 'run', 'basic')

@Controller('sessions')
export class SessionsController {
  constructor(
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Inject('ConversationMemory') private readonly memory: ConversationMemory,
    @Inject(WorkspaceProjectsStore) private readonly projects: WorkspaceProjectsStore,
    @Inject(WorkspaceSettingsService) private readonly settings: WorkspaceSettingsService,
    @Inject(AgentGateway) private readonly agentGateway: AgentGateway,
    @Inject(LlmHubService) private readonly llmHub: LlmHubService,
    @Inject(SessionRunService) private readonly runs: SessionRunService,
    @Inject(SchedulerService) private readonly scheduler: SchedulerService,
  ) {}

  private async ensureWorkspaceBootstrap(userId: string): Promise<void> {
    if (!multiWorkspaceEnabled()) return
    const cur = await this.settings.get()
    await bootstrapDefaultWorkspace({
      userId,
      defaultRoot: cur.workspaceRoot,
      projects: this.projects,
      sessions: this.sessions,
    })
  }

  @Get()
  async list(
    @Req() req: FastifyRequest,
    @Query('includeArchived') includeArchived?: string,
  ): Promise<Session[]> {
    const userId = req.user!.sub
    // 与 /workspaces 列表一致：先挂靠孤儿会话，避免与前端并行请求竞态
    await this.ensureWorkspaceBootstrap(userId)
    const include = includeArchived === '1' || includeArchived === 'true'
    const rows = await this.sessions.list(userId, { includeArchived: include })
    log.debug({ userId, count: rows.length, includeArchived: include }, 'sessions list')
    return rows.map(toSession)
  }

  /** 当前用户所有活跃 run 的 sessionId（意外中断时前端据此对齐运行态，不轮询对话） */
  @Get('running')
  async running(@Req() req: FastifyRequest): Promise<{
    sessionIds: string[]
    outcomes: Record<string, 'done' | 'interrupted'>
  }> {
    const userId = req.user!.sub
    const sessionIds = this.agentGateway.listActiveRunSessions(userId)
    // 每会话最近一次已结束 run 的真实结局（DB 持久化权威，服务端重启后仍可查）
    // 供前端对账：无本地缓存/广播丢失时据此补真灰/真红，而非一律灰。
    const outcomes: Record<string, 'done' | 'interrupted'> = {}
    if (sessionIds.length === 0) {
      // 无活跃 run 时才查历史结局：避免每次侧栏刷新都触发全表查询
      // 状态点策略：只返回最近 30 分钟内对话过的会话结局（长时间未使用不展示状态点）
      try {
        const since = new Date(Date.now() - 30 * 60 * 1000)
        const lastRuns = await this.runs.recentOutcomes(userId, since)
        for (const [sid, outcome] of lastRuns) outcomes[sid] = outcome
      } catch {
        // 查询失败退化为无结局（前端按本地记录降级），不阻断
      }
    }
    log.debug(
      { userId, count: sessionIds.length, outcomeCount: Object.keys(outcomes).length },
      'sessions running list',
    )
    return { sessionIds, outcomes }
  }

  /**
   * 会话上下文统计（切换会话时主动查询，避免展示上一会话残留）。
   * 不触发模型压缩：usedTokens 为按 memory 估算，压缩触发判定沿用现有 wouldCompress 语义；
   * 切换后若达阈值，下次对话 run 时会启动异步模型压缩（compressing 由 context_stats 事件推进）。
   */
  @Get(':id/context')
  async context(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{
    usedTokens: number
    limitTokens: number
    thresholdTokens: number
    compressed: boolean
    wouldCompress: boolean
    running?: boolean
    startedAt?: string
  }> {
    const userId = req.user!.sub
    const session = await this.sessions.get(userId, id)
    if (!session) throw new NotFoundException('session not found')
    if (this.memory instanceof PrismaConversationMemory) {
      await this.memory.hydrate(id, userId)
    }
    const messages = this.memory.getLlmMessages(id, userId)
    const hubModelId =
      session.activeModelId ?? (await this.llmHub.snapshot()).activeModelId ?? undefined
    const model = hubModelId ? await this.llmHub.getModelEntry(hubModelId) : null
    const live = this.agentGateway.peekActiveRunClock(userId, id)
    const limitTokens = live?.limitTokens ?? model?.contextTokens ?? 128000
    const thresholdTokens =
      live?.thresholdTokens ?? model?.compressThresholdTokens ?? Math.floor(limitTokens * 0.8)
    const display = computeContextDisplayStats(messages, {
      contextTokens: limitTokens,
      compressThresholdTokens: thresholdTokens,
    })
    log.debug(
      {
        userId,
        sessionId: id,
        usedTokens: display.usedTokens,
        limitTokens: display.limitTokens,
        thresholdTokens: display.thresholdTokens,
        wouldCompress: display.wouldCompress,
        running: Boolean(live),
      },
      'sessions context stats',
    )
    return {
      usedTokens: display.usedTokens,
      limitTokens: display.limitTokens,
      thresholdTokens: display.thresholdTokens,
      compressed: false,
      wouldCompress: display.wouldCompress,
      running: Boolean(live),
      startedAt: live?.startedAt,
    }
  }

  /**
   * 本会话的定时任务（`/loop` 面板）。
   *
   * `cmd::scheduler` 的登记表是进程内内存，这里只读不新增；id 与会话一起校验，
   * 不能让一个用户按 id 看到或取消别人的任务。
   */
  @Get(':id/schedules')
  async schedules(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ schedules: SessionSchedule[] }> {
    const userId = req.user!.sub
    const session = await this.sessions.get(userId, id)
    if (!session) throw new NotFoundException('session not found')
    const schedules = this.scheduler
      .list()
      .filter((job) => job.userId === userId && job.sessionId === id)
      .sort((a, b) => a.runAt - b.runAt)
      .map(toSessionSchedule)
    log.debug({ userId, sessionId: id, count: schedules.length }, 'session schedules listed')
    return { schedules }
  }

  @Delete(':id/schedules/:jobId')
  @HttpCode(200)
  async cancelSchedule(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Param('jobId') jobId: string,
  ): Promise<{ ok: true }> {
    const userId = req.user!.sub
    const session = await this.sessions.get(userId, id)
    if (!session) throw new NotFoundException('session not found')
    const job = this.scheduler
      .list()
      .find((item) => item.id === jobId && item.userId === userId && item.sessionId === id)
    if (!job) throw new NotFoundException('schedule not found')
    this.scheduler.cancel(job.id)
    log.debug({ userId, sessionId: id, jobId }, 'session schedule cancelled')
    return { ok: true }
  }

  @Post()
  async create(@Req() req: FastifyRequest, @Body() body: { title?: string }): Promise<Session> {
    const userId = req.user!.sub
    const title =
      typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 80)
        : '新会话'
    let workspaceId: string | undefined
    if (multiWorkspaceEnabled()) {
      await this.ensureWorkspaceBootstrap(userId)
      const projects = await this.projects.list(userId)
      workspaceId = projects.find((p) => !p.archived)?.id
    }
    const rec = await this.sessions.create(userId, title, workspaceId ? { workspaceId } : undefined)
    log.debug({ userId, sessionId: rec.id, workspaceId }, 'session created')
    return toSession(rec)
  }

  @Patch(':id')
  async updateMeta(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: UpdateSessionRequest,
  ): Promise<Session> {
    const userId = req.user!.sub
    if (!this.sessions.updateSessionMeta) {
      throw new NotFoundException('session meta update not supported')
    }
    const rec = await this.sessions.updateSessionMeta(userId, id, body)
    if (!rec) throw new NotFoundException('session not found')
    log.debug({ userId, sessionId: id }, 'session meta updated')
    return toSession(rec)
  }

  @Post(':id/archive')
  async archive(@Req() req: FastifyRequest, @Param('id') id: string): Promise<Session> {
    const rec = await this.sessions.archive(req.user!.sub, id)
    if (!rec) {
      throw new NotFoundException('session not found')
    }
    log.debug({ userId: req.user!.sub, sessionId: id }, 'session archived')
    return toSession(rec)
  }

  @Post(':id/unarchive')
  async unarchive(@Req() req: FastifyRequest, @Param('id') id: string): Promise<Session> {
    const rec = await this.sessions.unarchive(req.user!.sub, id)
    if (!rec) {
      throw new NotFoundException('session not found')
    }
    log.debug({ userId: req.user!.sub, sessionId: id }, 'session unarchived')
    return toSession(rec)
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: FastifyRequest, @Param('id') id: string): Promise<void> {
    const userId = req.user!.sub
    if (!(await this.sessions.delete(userId, id))) {
      throw new NotFoundException('session not found')
    }
    this.memory.purgeSession(id, userId)
    log.debug({ userId, sessionId: id }, 'session removed')
  }

  @Delete()
  async clearActive(@Req() req: FastifyRequest): Promise<{ deleted: string[] }> {
    const userId = req.user!.sub
    const ids = await this.sessions.clearActive(userId)
    for (const id of ids) {
      this.memory.purgeSession(id, userId)
    }
    log.debug({ userId, count: ids.length }, 'active sessions cleared')
    return { deleted: ids }
  }
}

function toSessionSchedule(job: SchedulerJob): SessionSchedule {
  return {
    id: job.id,
    sessionId: job.sessionId,
    task: job.task,
    runAt: new Date(job.runAt).toISOString(),
    ...(job.intervalMs ? { intervalMs: job.intervalMs } : {}),
    createdAt: new Date(job.createdAt).toISOString(),
  }
}

function toSession(rec: SessionRecord): Session {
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
    workspaceId: rec.workspaceId,
  }
}

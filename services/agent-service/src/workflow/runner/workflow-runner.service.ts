import { randomUUID } from 'node:crypto'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { Injectable, Inject, Optional } from '@nestjs/common'
import type {
  CreateWorkflowRunRequest,
  ValidateWorkflowRequest,
  ValidateWorkflowResult,
  WorkflowPrompt,
  WorkflowRunStatus,
  WorkflowRunSummary,
} from '@waw/shared-types'
import { Prisma } from '../../../generated/prisma-agent-client'
import { AgentRunner } from '../../agents/agent-runner'
import type { ConversationMemory } from '../../business/conversation-memory'
import type { SessionStore } from '../../business/session-store'
import { ToolExecutor } from '../../business/tools/surface/tool-executor'
import { ToolRegistry } from '../../business/tools/surface/tool-registry'
import { PluginHubService } from '../../business/plugin-hub/plugin-hub.service'
import type { PrismaService } from '../../db/prisma.service'
import { buildAgentSystemPrompt } from '../../business/prompts/build-agent-system-prompt'
import { rootLogger } from '../../shared/logger'
import { mergeResources } from '../graph/types'
import { validateWorkflowPrompt } from '../graph/validate'
import { createRunSandbox } from '../sandbox/run-sandbox'
import { spawnWorkflowWorker } from '../worker/spawn-workflow-worker'
import {
  executeWorkflowGraph,
  type WorkflowWorkerJob,
  type WorkflowWorkerResultFile,
} from './execute-graph'
import { readProgressFile, type ProgressSnapshot } from './run-progress'
import { emitWorkflowRun } from '../../business/workflow-run-bus'

const log = rootLogger.child({ module: 'workflow-runner' })
const RUNS_ROOT = process.env.WORKFLOW_RUNS_ROOT ?? join(process.cwd(), 'data', 'runs')

interface LiveRun {
  abort: AbortController
  status: WorkflowRunStatus
}

function preferInlineWorker(): boolean {
  return process.env.WORKFLOW_INLINE === '1' || process.env.VITEST === 'true'
}

@Injectable()
export class WorkflowRunnerService {
  private readonly live = new Map<string, LiveRun>()
  private readonly memoryStore = new Map<string, WorkflowRunSummary>()
  private readonly promptStore = new Map<string, WorkflowPrompt>()
  /** runId -> userId（patchStatus 终态广播需要；WorkflowRunSummary 不含 userId） */
  private readonly ownerStore = new Map<string, string>()

  constructor(
    private readonly agentRunner: AgentRunner,
    private readonly tools: ToolRegistry,
    private readonly toolExecutor: ToolExecutor,
    @Inject('ConversationMemory') private readonly memory: ConversationMemory,
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Optional() private readonly pluginHub?: PluginHubService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  validate(body: ValidateWorkflowRequest): ValidateWorkflowResult {
    return validateWorkflowPrompt(body.prompt)
  }

  async createRun(userId: string, body: CreateWorkflowRunRequest): Promise<WorkflowRunSummary> {
    const sessionId = String(body.sessionId ?? '').trim()
    if (!sessionId) throw new BadRequest('sessionId is required')
    const session = await this.sessions.get(userId, sessionId)
    if (!session) throw new BadRequest(`session not found: ${sessionId}`)

    const validated = validateWorkflowPrompt(body.prompt)
    if (!validated.ok || !validated.order) {
      throw new BadRequest(validated.errors?.join('; ') ?? 'invalid prompt')
    }

    const resources = mergeResources(body.resources)
    const id = randomUUID()
    const sandbox = await createRunSandbox(id, resources)
    const summary: WorkflowRunSummary = {
      id,
      sessionId,
      status: 'queued',
      sandboxMode: sandbox.mode,
      createdAt: new Date().toISOString(),
    }
    this.memoryStore.set(id, summary)
    this.ownerStore.set(id, userId)
    this.promptStore.set(id, body.prompt)
    await this.persistCreate(userId, summary, body.prompt, resources)

    const abort = new AbortController()
    this.live.set(id, { abort, status: 'queued' })
    emitWorkflowRun({ userId, sessionId, runId: id, status: 'queued' })

    void this.execute(
      id,
      userId,
      sessionId,
      body.prompt,
      validated.order,
      resources,
      sandbox,
      abort,
    )

    return summary
  }

  async getRun(userId: string, runId: string): Promise<WorkflowRunSummary | null> {
    const mem = this.memoryStore.get(runId)
    if (mem && (await this.owns(userId, mem.sessionId))) return this.mergeProgressFile(runId, mem)
    if (!this.prisma) return null
    const row = await this.prisma.wawWorkflowRun.findFirst({ where: { id: runId, userId } })
    return row ? this.mergeProgressFile(runId, rowToSummary(row)) : null
  }

  async getRunPrompt(userId: string, runId: string): Promise<WorkflowPrompt | null> {
    const run = await this.getRun(userId, runId)
    if (!run) return null
    const cached = this.promptStore.get(runId)
    if (cached) return cached
    if (!this.prisma) return null
    const row = await this.prisma.wawWorkflowRun.findFirst({
      where: { id: runId, userId },
      select: { promptJson: true },
    })
    if (!row?.promptJson || typeof row.promptJson !== 'object' || Array.isArray(row.promptJson)) {
      return null
    }
    const prompt = row.promptJson as unknown as WorkflowPrompt
    this.promptStore.set(runId, prompt)
    return prompt
  }

  /** 列出当前用户的工作流 Run（新→旧） */
  async listRuns(
    userId: string,
    opts?: { limit?: number; sessionId?: string },
  ): Promise<WorkflowRunSummary[]> {
    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200)
    const sessionId = opts?.sessionId?.trim()

    if (this.prisma) {
      const rows = await this.prisma.wawWorkflowRun.findMany({
        where: {
          userId,
          ...(sessionId ? { sessionId } : {}),
        },
        orderBy: { startedAt: 'desc' },
        take: limit,
      })
      return rows.map((row) => this.mergeProgressFile(row.id, rowToSummary(row)))
    }

    // 无 DB：内存 store
    const list = [...this.memoryStore.values()].filter(
      (r) => !sessionId || r.sessionId === sessionId,
    )
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return list.slice(0, limit).map((r) => this.mergeProgressFile(r.id, r))
  }

  async cancelRun(userId: string, runId: string): Promise<WorkflowRunSummary | null> {
    const run = await this.getRun(userId, runId)
    if (!run) return null
    const live = this.live.get(runId)
    if (live && (live.status === 'queued' || live.status === 'running')) {
      live.abort.abort()
      live.status = 'cancelled'
    }
    return this.patchStatus(runId, 'cancelled', { error: 'cancelled by user' })
  }

  private async execute(
    runId: string,
    userId: string,
    sessionId: string,
    prompt: WorkflowPrompt,
    order: string[],
    resources: ReturnType<typeof mergeResources>,
    sandbox: Awaited<ReturnType<typeof createRunSandbox>>,
    abort: AbortController,
  ): Promise<void> {
    const live = this.live.get(runId)
    if (live) live.status = 'running'
    await this.patchStatus(runId, 'running')
    emitWorkflowRun({ userId, sessionId, runId, status: 'running' })

    const timer = setTimeout(() => abort.abort(), resources.timeoutSec * 1000)

    try {
      if (preferInlineWorker()) {
        const result = await executeWorkflowGraph({
          runId,
          userId,
          sessionId,
          prompt,
          order,
          maxConcurrent: resources.maxConcurrent,
          network: resources.network,
          sandboxRoot: sandbox.runDir,
          cgroupPath: sandbox.cgroupPath,
          systemdSlice: sandbox.systemdSlice,
          signal: abort.signal,
          agentRunner: this.agentRunner,
          memory: this.memory,
          tools: this.tools,
          toolExecutor: this.toolExecutor,
          getToolUseCount: this.pluginHub
            ? (pluginId: string) => this.pluginHub!.getUseCount(pluginId)
            : undefined,
          buildSystemPrompt: (o) => buildAgentSystemPrompt(o),
          onProgress: (snap) => this.patchProgress(runId, snap),
        })
        if (result.status === 'completed') {
          await this.patchStatus(runId, 'completed', { outputs: result.outputs })
        } else {
          await this.patchStatus(runId, result.status, { error: result.error })
        }
        return
      }

      const job: WorkflowWorkerJob = {
        runId,
        userId,
        sessionId,
        prompt,
        order,
        maxConcurrent: resources.maxConcurrent,
        network: resources.network,
        timeoutSec: resources.timeoutSec,
        sandbox: {
          runDir: sandbox.runDir,
          mode: sandbox.mode,
          cgroupPath: sandbox.cgroupPath,
          systemdSlice: sandbox.systemdSlice,
        },
      }
      const jobPath = join(sandbox.runDir, 'job.json')
      writeFileSync(jobPath, `${JSON.stringify(job, null, 2)}\n`, 'utf8')

      log.info(
        {
          runId,
          mode: sandbox.mode,
          slice: sandbox.systemdSlice,
          jobPath,
        },
        'spawning per-run workflow worker',
      )

      const spawnResult = await spawnWorkflowWorker({
        jobPath,
        systemdSlice: sandbox.systemdSlice,
        cgroupPath: sandbox.cgroupPath,
        signal: abort.signal,
        timeoutMs: resources.timeoutSec * 1000 + 15_000,
      })

      const resultPath = join(sandbox.runDir, 'result.json')
      let fileResult: WorkflowWorkerResultFile | null = null
      if (existsSync(resultPath)) {
        try {
          fileResult = JSON.parse(readFileSync(resultPath, 'utf8')) as WorkflowWorkerResultFile
        } catch (err) {
          log.warn(
            { runId, err: err instanceof Error ? err.message : String(err) },
            'failed to parse worker result.json',
          )
        }
      }

      if (fileResult) {
        this.patchProgressFromFile(runId)
        if (fileResult.status === 'completed') {
          await this.patchStatus(runId, 'completed', { outputs: fileResult.outputs })
        } else {
          await this.patchStatus(runId, fileResult.status, {
            error:
              fileResult.error ?? (spawnResult.timedOut ? 'worker timed out' : 'worker failed'),
          })
        }
        return
      }

      const status: WorkflowRunStatus =
        abort.signal.aborted || spawnResult.timedOut ? 'cancelled' : 'failed'
      await this.patchStatus(runId, status, {
        error:
          spawnResult.stderr.trim().slice(0, 2000) ||
          (spawnResult.timedOut ? 'worker timed out' : `worker exit ${spawnResult.exitCode}`),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const status: WorkflowRunStatus = abort.signal.aborted ? 'cancelled' : 'failed'
      log.warn({ runId, err: message, status }, 'workflow run ended with error')
      await this.patchStatus(runId, status, { error: message })
    } finally {
      clearTimeout(timer)
      this.live.delete(runId)
      this.ownerStore.delete(runId)
      await sandbox.dispose()
    }
  }

  private async owns(userId: string, sessionId: string): Promise<boolean> {
    const s = await this.sessions.get(userId, sessionId)
    return Boolean(s)
  }

  private patchProgress(runId: string, snapshot: ProgressSnapshot): void {
    const prev = this.memoryStore.get(runId)
    if (!prev) return
    this.memoryStore.set(runId, {
      ...prev,
      nodes: snapshot.nodes,
      currentNodeId: snapshot.currentNodeId,
      progress: snapshot.progress,
    })
  }

  private patchProgressFromFile(runId: string): void {
    const prev = this.memoryStore.get(runId)
    if (!prev) return
    this.memoryStore.set(runId, this.mergeProgressFile(runId, prev))
  }

  private mergeProgressFile(runId: string, summary: WorkflowRunSummary): WorkflowRunSummary {
    try {
      const progress = readProgressFile(join(RUNS_ROOT, runId))
      if (!progress) return summary
      return {
        ...summary,
        nodes: progress.nodes,
        currentNodeId: progress.currentNodeId,
        progress: progress.progress,
      }
    } catch (err) {
      log.warn(
        { runId, err: err instanceof Error ? err.message : String(err) },
        'failed to parse progress.json',
      )
      return summary
    }
  }

  private async persistCreate(
    userId: string,
    summary: WorkflowRunSummary,
    prompt: WorkflowPrompt,
    resources: ReturnType<typeof mergeResources>,
  ): Promise<void> {
    if (!this.prisma) return
    await this.prisma.wawWorkflowRun.create({
      data: {
        id: summary.id,
        sessionId: summary.sessionId,
        userId,
        status: summary.status,
        sandboxMode: summary.sandboxMode,
        promptJson: prompt as unknown as Prisma.InputJsonValue,
        resources: resources as unknown as Prisma.InputJsonValue,
      },
    })
  }

  private async patchStatus(
    runId: string,
    status: WorkflowRunStatus,
    extra?: { error?: string; outputs?: Record<string, unknown> },
  ): Promise<WorkflowRunSummary> {
    const prev = this.memoryStore.get(runId)
    const next: WorkflowRunSummary = {
      ...(prev ?? {
        id: runId,
        sessionId: '',
        sandboxMode: 'degraded',
        createdAt: new Date().toISOString(),
      }),
      status,
      endedAt:
        status === 'completed' || status === 'failed' || status === 'cancelled'
          ? new Date().toISOString()
          : prev?.endedAt,
      error: extra?.error ?? prev?.error,
      outputs: extra?.outputs ?? prev?.outputs,
    }
    this.memoryStore.set(runId, next)
    if (status === 'completed' || status === 'failed' || status === 'cancelled') {
      emitWorkflowRun({
        userId: this.ownerStore.get(runId) ?? '',
        sessionId: next.sessionId,
        runId,
        status,
      })
    }

    if (this.prisma) {
      await this.prisma.wawWorkflowRun
        .update({
          where: { id: runId },
          data: {
            status,
            endedAt: next.endedAt ? new Date(next.endedAt) : undefined,
            error: extra?.error,
            resultJson: extra?.outputs
              ? (extra.outputs as unknown as Prisma.InputJsonValue)
              : undefined,
          },
        })
        .catch((err) => {
          log.warn(
            { runId, err: err instanceof Error ? err.message : String(err) },
            'persist status failed',
          )
        })
    }
    return next
  }
}

export class BadRequest extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BadRequest'
  }
}

function rowToSummary(row: {
  id: string
  sessionId: string
  status: string
  sandboxMode: string
  startedAt: Date
  endedAt: Date | null
  error: string | null
  resultJson: unknown
}): WorkflowRunSummary {
  return {
    id: row.id,
    sessionId: row.sessionId,
    status: row.status as WorkflowRunStatus,
    sandboxMode: row.sandboxMode as WorkflowRunSummary['sandboxMode'],
    createdAt: row.startedAt.toISOString(),
    endedAt: row.endedAt?.toISOString(),
    error: row.error ?? undefined,
    outputs: (row.resultJson as Record<string, unknown> | null) ?? undefined,
  }
}

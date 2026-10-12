/**
 * Per-run workflow worker 入口。
 * 用法: node dist/workflow/worker/worker-main.js <job.json路径>
 * 在 Run 的 systemd slice / cgroup 内自举 LLM+工具，执行整图，写 result.json。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { rootLogger } from '@desktop/shared/logger'
import {
  executeWorkflowGraph,
  type WorkflowWorkerJob,
  type WorkflowWorkerResultFile,
} from '../runner/execute-graph'
import { writeProgressFile } from '../runner/run-progress'
import { bootstrapWorkflowWorkerRuntime } from './workflow-worker.module'

const log = rootLogger.child({ module: 'workflow-worker' })

async function main(): Promise<void> {
  const jobPath = process.argv[2]
  if (!jobPath || !existsSync(jobPath)) {
    throw new Error(`job file required: ${jobPath ?? '(missing)'}`)
  }

  const job = JSON.parse(readFileSync(jobPath, 'utf8')) as WorkflowWorkerJob
  const resultPath = `${job.sandbox.runDir}/result.json`
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), Math.max(1, job.timeoutSec) * 1000)

  const onSignal = (): void => abort.abort()
  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)

  let cgroup: string | undefined
  try {
    cgroup = readFileSync('/proc/self/cgroup', 'utf8').trim()
  } catch {
    /* ignore */
  }

  log.info(
    {
      runId: job.runId,
      pid: process.pid,
      sandboxMode: job.sandbox.mode,
      slice: job.sandbox.systemdSlice,
      cgroup,
    },
    'workflow worker start',
  )

  const runtime = await bootstrapWorkflowWorkerRuntime()
  try {
    const result = await executeWorkflowGraph({
      runId: job.runId,
      userId: job.userId,
      sessionId: job.sessionId,
      prompt: job.prompt,
      order: job.order,
      maxConcurrent: job.maxConcurrent,
      network: job.network,
      sandboxRoot: job.sandbox.runDir,
      cgroupPath: job.sandbox.cgroupPath,
      systemdSlice: job.sandbox.systemdSlice,
      signal: abort.signal,
      agentRunner: runtime.agentRunner,
      memory: runtime.memory,
      tools: runtime.tools,
      toolExecutor: runtime.toolExecutor,
      getToolUseCount: runtime.getToolUseCount,
      buildSystemPrompt: runtime.buildSystemPrompt,
      onProgress: (snap) => writeProgressFile(job.sandbox.runDir, snap),
    })

    const out: WorkflowWorkerResultFile = {
      status: result.status,
      outputs: result.outputs,
      error: result.error,
      workerPid: process.pid,
      cgroup,
    }
    writeFileSync(resultPath, `${JSON.stringify(out, null, 2)}\n`, 'utf8')
    log.info({ runId: job.runId, status: result.status, pid: process.pid }, 'workflow worker done')
    const code = result.status === 'completed' ? 0 : 1
    // Nest/Prisma/插件句柄可能导致 close 挂起；限时关闭后强制退出，避免拖死 systemd-run --wait
    await Promise.race([
      runtime.app.close().catch(() => undefined),
      new Promise<void>((r) => setTimeout(r, 2_000)),
    ])
    process.exit(code)
  } finally {
    clearTimeout(timer)
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err)
  log.error({ err: message }, 'workflow worker failed')
  try {
    const jobPath = process.argv[2]
    if (jobPath && existsSync(jobPath)) {
      const job = JSON.parse(readFileSync(jobPath, 'utf8')) as WorkflowWorkerJob
      const out: WorkflowWorkerResultFile = {
        status: 'failed',
        error: message,
        workerPid: process.pid,
      }
      writeFileSync(
        `${job.sandbox.runDir}/result.json`,
        `${JSON.stringify(out, null, 2)}\n`,
        'utf8',
      )
    }
  } catch {
    /* ignore */
  }
  process.exit(1)
})

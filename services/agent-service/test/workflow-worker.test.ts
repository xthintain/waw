import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createRunSandbox } from '../src/workflow/sandbox/run-sandbox'
import { spawnWorkflowWorker } from '../src/workflow/worker/spawn-workflow-worker'
import type {
  WorkflowWorkerJob,
  WorkflowWorkerResultFile,
} from '../src/workflow/runner/execute-graph'
import { readProgressFile } from '../src/workflow/runner/run-progress'

const workerJs = join(__dirname, '../dist/workflow/worker/worker-main.js')

describe('per-run workflow worker process', () => {
  it('在 slice 内跑 worker，result 含独立 pid/cgroup', async () => {
    if (!existsSync(workerJs)) {
      // 需先 nest build；CI/本地未编译时跳过
      return
    }
    if (!process.env.JWT_SECRET) {
      process.env.JWT_SECRET = 'test-jwt-for-workflow-worker'
    }

    const runId = `wkr-${Date.now()}`
    const sandbox = await createRunSandbox(runId, {
      memoryMb: 256,
      cpuShares: 256,
      diskMb: 128,
      timeoutSec: 90,
      network: 'allow',
    })

    const job: WorkflowWorkerJob = {
      runId,
      userId: 'u-worker-test',
      sessionId: 's-worker-test',
      prompt: {
        '1': { class_type: 'InputText', inputs: { text: 'from-worker' } },
        '2': { class_type: 'Output', inputs: { value: ['1', 0], key: 'out' } },
      },
      order: ['1', '2'],
      network: 'allow',
      timeoutSec: 60,
      sandbox: {
        runDir: sandbox.runDir,
        mode: sandbox.mode,
        cgroupPath: sandbox.cgroupPath,
        systemdSlice: sandbox.systemdSlice,
      },
    }
    const jobPath = join(sandbox.runDir, 'job.json')
    writeFileSync(jobPath, JSON.stringify(job))

    const abort = new AbortController()
    const parentPid = process.pid
    const spawnResult = await spawnWorkflowWorker({
      jobPath,
      systemdSlice: sandbox.systemdSlice,
      cgroupPath: sandbox.cgroupPath,
      signal: abort.signal,
      timeoutMs: 90_000,
    })

    const resultPath = join(sandbox.runDir, 'result.json')
    expect(existsSync(resultPath), `stderr=${spawnResult.stderr}`).toBe(true)
    const result = JSON.parse(readFileSync(resultPath, 'utf8')) as WorkflowWorkerResultFile

    expect(result.status).toBe('completed')
    expect(result.outputs?.out).toBe('from-worker')
    expect(result.workerPid).toBeGreaterThan(0)
    expect(result.workerPid).not.toBe(parentPid)
    const progress = readProgressFile(sandbox.runDir)
    expect(progress?.progress).toEqual({ done: 2, total: 2 })
    expect(progress?.nodes.map((n) => n.status)).toEqual(['completed', 'completed'])
    if (process.platform === 'linux' && sandbox.mode !== 'degraded') {
      expect(result.cgroup ?? '').toMatch(/waw-run/)
      expect(result.cgroup ?? '').not.toMatch(/session-\d+\.scope/)
    }

    process.env.WORKFLOW_CLEAN_RUN_DIR = '1'
    await sandbox.dispose()
  }, 120_000)
})

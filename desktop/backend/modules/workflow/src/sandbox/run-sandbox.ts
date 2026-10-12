import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { platform } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { WorkflowResources, WorkflowSandboxMode } from '@desktop/shared-types'
import { rootLogger } from '@desktop/shared/logger'

const execFileAsync = promisify(execFile)
const log = rootLogger.child({ module: 'run-sandbox' })

const RUNS_ROOT = process.env.WORKFLOW_RUNS_ROOT ?? join(process.cwd(), 'data', 'runs')
const CGROUP_ROOT = process.env.WORKFLOW_CGROUP_ROOT ?? '/sys/fs/cgroup/waw.runs'

export interface RunSandboxHandle {
  runId: string
  runDir: string
  mode: WorkflowSandboxMode
  /** 直接可写的 cgroup v2 路径（若有） */
  cgroupPath?: string
  /** systemd --user 瞬时 slice，子进程经 systemd-run 进入 */
  systemdSlice?: string
  dispose: () => Promise<void>
}

function cpuSharesToQuotaPercent(cpuShares: number): number {
  // 1024 ≈ 100%；下限 5%，上限 400%（多核）
  return Math.min(400, Math.max(5, Math.round((Math.max(1, cpuShares) / 1024) * 100)))
}

async function tryDirectCgroup(
  runId: string,
  resources: Required<WorkflowResources>,
): Promise<{ cgroupPath: string } | null> {
  if (platform() !== 'linux' || !existsSync('/sys/fs/cgroup/cgroup.controllers')) return null
  try {
    mkdirSync(CGROUP_ROOT, { recursive: true })
    const path = join(CGROUP_ROOT, runId)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'memory.max'), String(Math.max(64, resources.memoryMb) * 1024 * 1024))
    const weight = Math.min(10000, Math.max(1, Math.round(resources.cpuShares / 10)))
    writeFileSync(join(path, 'cpu.weight'), String(weight))
    log.info({ runId, path, memoryMb: resources.memoryMb, weight }, 'cgroup created')
    return { cgroupPath: path }
  } catch (err) {
    log.warn(
      { runId, err: err instanceof Error ? err.message : String(err) },
      'direct cgroup unavailable',
    )
    return null
  }
}

async function trySystemdSlice(
  runId: string,
  resources: Required<WorkflowResources>,
): Promise<{ slice: string; unit: string; cgroupPath: string } | null> {
  if (platform() !== 'linux') return null
  if (process.env.WORKFLOW_SYSTEMD_SANDBOX === '0') return null

  const slice = `waw-run-${runId.replace(/[^a-zA-Z0-9]/g, '')}.slice`
  const unit = `waw-run-${runId.replace(/[^a-zA-Z0-9]/g, '')}-keeper`
  const memoryMax = `${Math.max(64, resources.memoryMb)}M`
  const cpuQuota = `${cpuSharesToQuotaPercent(resources.cpuShares)}%`
  const tasksMax = String(Math.max(32, Math.min(512, Math.round(resources.cpuShares / 2))))

  try {
    await execFileAsync(
      'systemd-run',
      ['--user', `--unit=${unit}`, `--slice=${slice}`, 'sleep', '86400'],
      { timeout: 15_000 },
    )
    await execFileAsync(
      'systemctl',
      [
        '--user',
        'set-property',
        slice,
        `MemoryMax=${memoryMax}`,
        `CPUQuota=${cpuQuota}`,
        `TasksMax=${tasksMax}`,
      ],
      { timeout: 15_000 },
    )
    const { stdout } = await execFileAsync(
      'systemctl',
      ['--user', 'show', slice, '-p', 'ControlGroup', '--value'],
      { timeout: 10_000 },
    )
    const cgRel = stdout.trim()
    const cgroupPath = cgRel ? join('/sys/fs/cgroup', cgRel) : ''
    if (!cgroupPath || !existsSync(cgroupPath)) {
      throw new Error(`slice cgroup missing: ${cgRel || '(empty)'}`)
    }
    // set-property 可能略延迟；短等后确认 memory.max
    await new Promise((r) => setTimeout(r, 80))
    const memMax = existsSync(join(cgroupPath, 'memory.max'))
      ? readFileSync(join(cgroupPath, 'memory.max'), 'utf8').trim()
      : ''
    log.info(
      { runId, slice, unit, cgroupPath, memoryMax, cpuQuota, tasksMax, observedMemoryMax: memMax },
      'systemd slice sandbox created',
    )
    return { slice, unit, cgroupPath }
  } catch (err) {
    try {
      await execFileAsync('systemctl', ['--user', 'stop', `${unit}.service`], { timeout: 10_000 })
    } catch {
      /* ignore */
    }
    log.warn(
      { runId, err: err instanceof Error ? err.message : String(err) },
      'systemd slice unavailable',
    )
    return null
  }
}

export async function createRunSandbox(
  runId: string,
  resources: Required<WorkflowResources>,
): Promise<RunSandboxHandle> {
  const runDir = join(RUNS_ROOT, runId)
  mkdirSync(runDir, { recursive: true })
  writeFileSync(join(runDir, '.waw-run'), `${runId}\n`, 'utf8')

  let mode: WorkflowSandboxMode = 'degraded'
  let cgroupPath: string | undefined
  let systemdSlice: string | undefined
  let keeperUnit: string | undefined

  const direct = await tryDirectCgroup(runId, resources)
  if (direct) {
    mode = 'cgroup'
    cgroupPath = direct.cgroupPath
  } else {
    const sd = await trySystemdSlice(runId, resources)
    if (sd) {
      mode = 'systemd'
      systemdSlice = sd.slice
      cgroupPath = sd.cgroupPath
      keeperUnit = sd.unit
    } else {
      log.info({ runId, platform: platform() }, 'sandbox degraded (no writable cgroup / systemd)')
    }
  }

  return {
    runId,
    runDir,
    mode,
    cgroupPath,
    systemdSlice,
    dispose: async () => {
      if (keeperUnit) {
        try {
          await execFileAsync('systemctl', ['--user', 'stop', `${keeperUnit}.service`], {
            timeout: 15_000,
          })
        } catch (err) {
          log.warn(
            { runId, err: err instanceof Error ? err.message : String(err) },
            'systemd keeper stop failed',
          )
        }
        try {
          await execFileAsync('systemctl', ['--user', 'reset-failed', `${keeperUnit}.service`], {
            timeout: 5_000,
          })
        } catch {
          /* ignore */
        }
      }
      if (systemdSlice) {
        try {
          await execFileAsync('systemctl', ['--user', 'stop', systemdSlice], { timeout: 10_000 })
        } catch {
          /* slice 可能已随 keeper 消失 */
        }
        try {
          await execFileAsync('systemctl', ['--user', 'reset-failed', systemdSlice], {
            timeout: 5_000,
          })
        } catch {
          /* ignore */
        }
      }
      if (mode === 'cgroup' && cgroupPath && existsSync(cgroupPath)) {
        try {
          rmSync(cgroupPath, { recursive: true, force: true })
        } catch (err) {
          log.warn(
            { runId, err: err instanceof Error ? err.message : String(err) },
            'cgroup cleanup failed',
          )
        }
      }
      if (process.env.WORKFLOW_CLEAN_RUN_DIR === '1') {
        try {
          rmSync(runDir, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      }
    },
  }
}

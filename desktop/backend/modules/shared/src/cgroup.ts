import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rootLogger } from './logger'

const log = rootLogger.child({ module: 'cgroup' })

/** 将子进程 PID 挂入 cgroup v2（若路径可用） */
export function attachPidToCgroup(cgroupPath: string | undefined, pid: number): void {
  if (!cgroupPath) return
  try {
    writeFileSync(join(cgroupPath, 'cgroup.procs'), String(pid))
  } catch (err) {
    log.warn(
      { cgroupPath, pid, err: err instanceof Error ? err.message : String(err) },
      'attach pid to cgroup failed',
    )
  }
}

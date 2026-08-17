import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { pidFilePath } from './paths.js'
import { clearRuntimeState, readRuntimeState } from './runtime-state.js'

function killPid(pid: number): void {
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      process.kill(pid, 'SIGTERM')
    }
  } catch {
    /* already dead */
  }
}

export async function runStop(): Promise<void> {
  const pidPath = pidFilePath()
  if (existsSync(pidPath)) {
    const raw = readFileSync(pidPath, 'utf8').trim()
    const pid = Number(raw)
    if (Number.isFinite(pid) && pid > 0) {
      console.log(`[stop] signalling orchestrator pid ${pid}`)
      killPid(pid)
    }
    try {
      unlinkSync(pidPath)
    } catch {
      /* ignore */
    }
  } else {
    console.log('[stop] no orchestrator.pid (already stopped?)')
  }

  const state = readRuntimeState()
  if (state?.pids) {
    for (const [name, pid] of Object.entries(state.pids)) {
      if (pid) {
        console.log(`[stop] kill ${name} pid ${pid}`)
        killPid(pid)
      }
    }
  }
  clearRuntimeState()
  console.log('[stop] done (embedded PG data kept under .waw/pg if any)')
}

export function runStatus(): void {
  const state = readRuntimeState()
  if (!state) {
    console.log('not running (no .waw/runtime.json)')
    return
  }
  console.log(JSON.stringify(state, null, 2))
}

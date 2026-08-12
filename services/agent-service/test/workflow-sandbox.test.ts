import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createRunSandbox } from '../src/workflow/sandbox/run-sandbox'
import { runShell } from '../src/shared/run-shell'

describe('workflow run sandbox isolation', () => {
  it('创建独立目录 + systemd/cgroup 物理资源边界，子进程进入该边界', async () => {
    const runId = `test-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    const sandbox = await createRunSandbox(runId, {
      memoryMb: 96,
      cpuShares: 256,
      diskMb: 256,
      timeoutSec: 60,
      network: 'allow',
    })

    try {
      expect(sandbox.runDir).toContain(runId)
      expect(readFileSync(join(sandbox.runDir, '.waw-run'), 'utf8').trim()).toBe(runId)

      if (process.platform === 'linux') {
        expect(['systemd', 'cgroup']).toContain(sandbox.mode)
        expect(sandbox.cgroupPath).toBeTruthy()
        const memMax = readFileSync(join(sandbox.cgroupPath!, 'memory.max'), 'utf8').trim()
        expect(Number(memMax)).toBe(96 * 1024 * 1024)

        const probe = await runShell({
          command: [
            'CG=$(cut -d: -f3 /proc/self/cgroup)',
            'echo CGROUP=$CG',
            'P=/sys/fs/cgroup$CG',
            'MEM=max',
            'while [ -n "$P" ] && [ "$P" != "/sys/fs/cgroup" ]; do if [ -f "$P/memory.max" ]; then V=$(cat "$P/memory.max"); if [ "$V" != "max" ]; then MEM=$V; break; fi; fi; P=$(dirname "$P"); done',
            'echo MEM=$MEM',
          ].join('\n'),
          cwd: sandbox.runDir,
          timeoutMs: 20_000,
          systemdSlice: sandbox.systemdSlice,
          cgroupPath: sandbox.mode === 'cgroup' ? sandbox.cgroupPath : undefined,
        })
        expect(probe.exitCode, probe.stderr || probe.stdout).toBe(0)
        expect(probe.stdout).toMatch(/waw-run-|waw\.runs/)
        // 子进程不在登录 session.scope（与 Nest 主进程物理分隔）
        expect(probe.stdout).not.toMatch(/session-\d+\.scope/)
        expect(probe.stdout).toMatch(/MEM=100663296/)
      } else {
        expect(sandbox.mode).toBe('degraded')
      }
    } finally {
      process.env.WORKFLOW_CLEAN_RUN_DIR = '1'
      await sandbox.dispose()
    }
  }, 30_000)

  it('两个 Run 使用不同 slice/cgroup，互不共享', async () => {
    if (process.platform !== 'linux') return

    const a = await createRunSandbox(`a-${Date.now()}`, {
      memoryMb: 80,
      cpuShares: 128,
      diskMb: 128,
      timeoutSec: 30,
      network: 'deny',
    })
    const b = await createRunSandbox(`b-${Date.now()}`, {
      memoryMb: 120,
      cpuShares: 256,
      diskMb: 128,
      timeoutSec: 30,
      network: 'deny',
    })
    try {
      expect(a.mode).not.toBe('degraded')
      expect(b.mode).not.toBe('degraded')
      expect(a.cgroupPath).not.toBe(b.cgroupPath)
      expect(a.systemdSlice ?? a.cgroupPath).not.toBe(b.systemdSlice ?? b.cgroupPath)
      expect(a.runDir).not.toBe(b.runDir)
    } finally {
      process.env.WORKFLOW_CLEAN_RUN_DIR = '1'
      await a.dispose()
      await b.dispose()
    }
  }, 30_000)
})

/**
 * Recovery keeps trying until the stream is back.
 *
 * The cases are the ones the one-shot version got wrong: a host that comes
 * back late, a restart the shell refuses (browser mode), a host that never
 * comes back, and a reconnect that happens on its own mid-cycle.
 */
import { describe, expect, it } from 'vitest'
import {
  RECOVERY_BOOT_PROBES,
  RECOVERY_FIRST_DELAY_MS,
  RECOVERY_PROBE_INTERVAL_MS,
  RECOVERY_RETRY_DELAY_MS,
  recoverHost,
  type HostRecoveryDeps,
  type HostRecoveryStatus,
} from './host-recovery'

function harness(over: Partial<HostRecoveryDeps> = {}) {
  const sleeps: number[] = []
  const statuses: HostRecoveryStatus[] = []
  let restartCalls = 0
  let lost = 0
  let up = 0
  const deps: HostRecoveryDeps = {
    probe: async () => false,
    restart: async () => {
      restartCalls += 1
      return true
    },
    isDone: () => false,
    onStatus: (status) => statuses.push(status),
    onLost: () => {
      lost += 1
    },
    onUp: () => {
      up += 1
    },
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    ...over,
  }
  return {
    deps,
    sleeps,
    statuses,
    get restartCalls() {
      return restartCalls
    },
    get lost() {
      return lost
    },
    get up() {
      return up
    },
  }
}

describe('recoverHost', () => {
  it('waits one beat before the first probe', async () => {
    const run = harness({ probe: async () => true })
    await recoverHost(run.deps)
    expect(run.sleeps[0]).toBe(RECOVERY_FIRST_DELAY_MS)
    expect(run.up).toBe(1)
    expect(run.lost).toBe(0)
    expect(run.restartCalls).toBe(0)
  })

  it('settles the dead run once, asks the shell, and reopens the stream', async () => {
    let probes = 0
    const run = harness({
      probe: async () => {
        probes += 1
        // First two probes fail (pre-restart, first boot window); then up.
        return probes > 2
      },
    })
    await recoverHost(run.deps)
    expect(run.lost).toBe(1)
    expect(run.restartCalls).toBe(1)
    expect(run.up).toBe(1)
    expect(run.statuses[0]).toMatchObject({ phase: 'restarting', message: '正在重启 TUI 宿主…' })
    expect(run.sleeps).toContain(RECOVERY_PROBE_INTERVAL_MS)
  })

  it('says the host is not answering when the shell refuses to restart', async () => {
    let probes = 0
    const run = harness({
      restart: async () => false,
      probe: async () => {
        probes += 1
        return probes > 1
      },
    })
    await recoverHost(run.deps)
    expect(run.statuses.some((status) => status.phase === 'unavailable')).toBe(true)
    expect(run.up).toBe(1)
  })

  it('keeps cycling while the host stays down, without asking every cycle', async () => {
    let cycles = 0
    const run = harness({
      isDone: () => cycles >= 5,
      sleep: async (ms) => {
        if (ms === RECOVERY_RETRY_DELAY_MS) cycles += 1
      },
    })
    await recoverHost(run.deps)
    // Attempts 1..3 ask; 4 does not; 5 asks again.
    expect(run.restartCalls).toBe(4)
    expect(run.lost).toBe(1)
    expect(run.up).toBe(0)
    expect(run.statuses.at(-1)?.message).toBe('TUI 宿主仍未启动，正在重试')
  })

  it('stops as soon as the stream reconnects on its own', async () => {
    let bootProbes = 0
    const run = harness({
      probe: async () => false,
      isDone: () => bootProbes >= 3,
      sleep: async (ms) => {
        if (ms === RECOVERY_PROBE_INTERVAL_MS) bootProbes += 1
      },
    })
    await recoverHost(run.deps)
    expect(run.up).toBe(0)
    // It left in the boot window rather than running out the whole budget.
    expect(bootProbes).toBeLessThan(RECOVERY_BOOT_PROBES)
  })
})

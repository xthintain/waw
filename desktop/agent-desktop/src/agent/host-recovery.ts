/**
 * Bring a dead TUI host back without relaunching the app.
 *
 * The shell owns the process, but the webview is the side that watches
 * `/health` between restarts, and the only side that knows a conversation was
 * in flight. A single retry was not enough: a status blip while the host was
 * still alive cleared the flag, the one delayed probe then found a healthy
 * host and returned, and the death that followed had no watcher left — the
 * banner stayed at "正在重启 TUI 宿主…" and the card of the call that asked
 * for the restart stayed `Running` forever.
 *
 * So this loop keeps going until the stream is back: ask the shell to restart,
 * wait out a boot window, probe again, and only then slow down to a steady
 * cadence. Every step is injectable — the provider owns the timers and the
 * store, this module owns the sequence.
 */

/** A drop for one SSE beat heals itself; give it time before asking the shell. */
export const RECOVERY_FIRST_DELAY_MS = 6_000
/** Inside a boot window a host answers within a couple of seconds. */
export const RECOVERY_PROBE_INTERVAL_MS = 1_500
/** 12 probes ≈ the shell's own 12s spawn budget plus plugin boot. */
export const RECOVERY_BOOT_PROBES = 12
/** Between full cycles: long enough to not spin, short enough to heal unattended. */
export const RECOVERY_RETRY_DELAY_MS = 20_000
/** Asking for a restart every cycle would kill a host that is booting; the
 *  shell's own watchdog also spawns, so after the first cycles this only
 *  re-pokes it occasionally. */
const RESTART_ATTEMPTS = 3
const RESTART_EVERY = 5

export interface HostRecoveryStatus {
  phase: 'restarting' | 'unavailable'
  message: string
  attempt: number
}

export interface HostRecoveryDeps {
  /** The host answers `/health` right now. */
  probe: () => Promise<boolean>
  /** Ask the shell to stop and start the host; false in browser mode. */
  restart: () => Promise<boolean>
  /** True once the stream reconnected on its own or the provider unmounted. */
  isDone: () => boolean
  onStatus: (status: HostRecoveryStatus) => void
  /** The host is confirmed gone: nothing it was running will ever finish. */
  onLost: () => void
  /** The host answers again; reopen the stream now instead of at the next tick. */
  onUp: () => void
  sleep: (ms: number) => Promise<void>
}

export async function recoverHost(deps: HostRecoveryDeps): Promise<void> {
  await deps.sleep(RECOVERY_FIRST_DELAY_MS)
  let attempt = 0
  while (!deps.isDone()) {
    attempt += 1
    if (await deps.probe()) {
      deps.onUp()
      return
    }
    deps.onStatus({ phase: 'restarting', message: '正在重启 TUI 宿主…', attempt })
    // One settlement per recovery, before the first restart ask: everything
    // the dead process held is already lost.
    if (attempt === 1) deps.onLost()
    if (attempt <= RESTART_ATTEMPTS || attempt % RESTART_EVERY === 0) {
      const asked = await deps.restart()
      if (!asked && attempt === 1) {
        // Browser mode (or a shell without the command): say the truth instead
        // of leaving the banner promising a restart that cannot happen.
        deps.onStatus({ phase: 'unavailable', message: 'TUI 宿主未响应，正在重试', attempt })
      }
    }
    for (let probe = 0; probe < RECOVERY_BOOT_PROBES; probe += 1) {
      await deps.sleep(RECOVERY_PROBE_INTERVAL_MS)
      if (deps.isDone()) return
      if (await deps.probe()) {
        deps.onUp()
        return
      }
    }
    if (deps.isDone()) return
    deps.onStatus({ phase: 'restarting', message: 'TUI 宿主仍未启动，正在重试', attempt })
    await deps.sleep(RECOVERY_RETRY_DELAY_MS)
  }
}

/**
 * Which Node the host needs, and why.
 *
 * The host opens its session database through `node:sqlite`. That module was
 * experimental and behind `--experimental-sqlite` before Node 22.13 / 23.4, and
 * an ESM import of it fails before any of our error handling runs — the process
 * dies with a generic "No such built-in module" and the desktop then waits out
 * its startup timeout for a host that was never going to run.
 *
 * Keeping the rule as a pure function (and the check in `preflight.ts`) lets the
 * version table be tested without spawning Node versions we do not have.
 */

export interface NodeVersionVerdict {
  ok: boolean
  /** Present when `ok` is false; safe to print as-is. */
  message?: string
}

/** `22.13.0` / `v23.4.0-rc.1` → `[22, 13, 0]`; anything unparseable → null. */
export function parseNodeVersion(
  version: string | null | undefined,
): [number, number, number] | null {
  if (!version) return null
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * `node:sqlite` is flagged off before 22.13 and before 23.4 within the 23.x
 * line; every later release has it unflagged. Node 24+ is accepted outright.
 */
export function nodeVersionSupported(version: string | null | undefined): NodeVersionVerdict {
  const parsed = parseNodeVersion(version)
  if (!parsed) {
    return {
      ok: false,
      message: `无法识别 Node 版本（${version ?? '未知'}）；TUI 宿主需要 Node >=22.13（带 node:sqlite）。`,
    }
  }
  const [major, minor] = parsed
  const supported = major >= 24 || (major === 22 && minor >= 13) || (major === 23 && minor >= 4)
  if (supported) return { ok: true }
  return {
    ok: false,
    message:
      `TUI 宿主需要 Node >=22.13（或 >=23.4 的 23.x），当前为 ${version}。` +
      '更早的 Node 没有可用的 node:sqlite，宿主会在打开会话库时直接退出。' +
      '请升级 Node 后重启桌面端。',
  }
}

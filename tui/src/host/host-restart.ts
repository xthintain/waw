/**
 * Self-restart for the HTTP host.
 *
 * A restart cannot be done in place: the plugin hub owns child processes and
 * the tool catalog was assembled at boot, so only a fresh process reloads the
 * plugin system. The host therefore leaves a restart intent on disk, arms a
 * detached supervisor to bring it back, and exits. The replacement process
 * claims the intent, reports what reloaded as the result of the tool call the
 * old process died inside, and lets the conversation continue.
 *
 * The intent is the only thing that survives; everything a restart would lose
 * on purpose (runs, background tasks) is refused BEFORE the process goes down.
 */
import { closeSync, openSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { HostRestartPort } from '../agent/desktop-ports/types.js'
import { renameWithRetry } from '../local/atomic-rename.js'
import type { RestartWakeInput, RestartWakeOutcome } from '../feed/types.js'

export const RESTART_INTENT_VERSION = 1
/** A second restart this soon after one completed is a loop, not a request. */
export const HOST_RESTART_COOLDOWN_MS = 30_000
/** An intent older than this belongs to a host that never came back. */
export const RESTART_WAKE_MAX_AGE_MS = 10 * 60_000
/** How long the host may take to exit before the restart is called off. */
const EXIT_GRACE_MS = 8_000

export interface RestartIntent {
  version: 1
  /** The conversation to wake once the replacement host is listening. */
  sessionId: string
  /** The run that issued the tool call — the answer is appended to it. */
  requestId: string
  reason?: string
  port: number
  oldPid: number
  oldInstance: string
  createdAt: number
}

export interface RestartSupervisorSpec {
  oldPid: number
  port: number
  execPath: string
  execArgv: string[]
  entry: string
  cwd: string
  env: Record<string, string | undefined>
  /** Total budget for the old process to die and the port to free up. */
  deadlineMs?: number
}

const intentPath = (configDir: string): string => join(configDir, 'host-restart.json')
const claimedPath = (configDir: string): string => join(configDir, 'host-restart.claimed.json')
const lastPath = (configDir: string): string => join(configDir, 'host-restart-last.json')
const specPath = (configDir: string): string => join(configDir, 'host-restart-supervisor.json')
export const hostRestartLogPath = (configDir: string): string => join(configDir, 'host-restart.log')

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await renameWithRetry(tmp, path)
}

function parseIntent(raw: unknown): RestartIntent | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (o.version !== RESTART_INTENT_VERSION) return null
  if (typeof o.sessionId !== 'string' || o.sessionId.length === 0) return null
  if (typeof o.requestId !== 'string') return null
  if (typeof o.port !== 'number' || !Number.isInteger(o.port)) return null
  if (typeof o.oldPid !== 'number') return null
  if (typeof o.oldInstance !== 'string') return null
  if (typeof o.createdAt !== 'number' || !Number.isFinite(o.createdAt)) return null
  const reason = typeof o.reason === 'string' && o.reason.trim() ? o.reason.trim() : undefined
  return {
    version: 1,
    sessionId: o.sessionId,
    requestId: o.requestId,
    ...(reason ? { reason } : {}),
    port: o.port,
    oldPid: o.oldPid,
    oldInstance: o.oldInstance,
    createdAt: o.createdAt,
  }
}

export async function writeRestartIntent(configDir: string, intent: RestartIntent): Promise<void> {
  await writeJsonAtomic(intentPath(configDir), intent)
}

export async function readRestartIntent(configDir: string): Promise<RestartIntent | null> {
  try {
    return parseIntent(JSON.parse(await readFile(intentPath(configDir), 'utf8')))
  } catch {
    return null
  }
}

export type RestartClaim =
  { status: 'none' } | { status: 'unreadable' } | { status: 'claimed'; intent: RestartIntent }

/**
 * Take ownership of a pending intent. The rename is the lock: a second host on
 * the same config directory can read the file but only one can claim it.
 */
export async function claimRestartIntent(configDir: string): Promise<RestartClaim> {
  let text: string
  try {
    text = await readFile(intentPath(configDir), 'utf8')
  } catch {
    return { status: 'none' }
  }
  let intent: RestartIntent | null = null
  try {
    intent = parseIntent(JSON.parse(text))
  } catch {
    intent = null
  }
  if (!intent) {
    await rm(intentPath(configDir), { force: true }).catch(() => undefined)
    return { status: 'unreadable' }
  }
  try {
    await renameWithRetry(intentPath(configDir), claimedPath(configDir))
  } catch {
    return { status: 'none' }
  }
  return { status: 'claimed', intent }
}

/** Give an intent back — used when the claim turns out not to be ours. */
export async function releaseRestartIntent(
  configDir: string,
  intent: RestartIntent,
): Promise<void> {
  await writeRestartIntent(configDir, intent).catch(() => undefined)
  await rm(claimedPath(configDir), { force: true }).catch(() => undefined)
}

export async function clearClaimedRestartIntent(configDir: string): Promise<void> {
  await rm(claimedPath(configDir), { force: true }).catch(() => undefined)
}

export async function clearRestartIntent(configDir: string): Promise<void> {
  await rm(intentPath(configDir), { force: true }).catch(() => undefined)
  await clearClaimedRestartIntent(configDir)
}

/** Time since the last COMPLETED restart; `Infinity` when there is none. */
export async function lastRestartAgeMs(configDir: string, now = Date.now()): Promise<number> {
  try {
    const raw = JSON.parse(await readFile(lastPath(configDir), 'utf8')) as {
      completedAt?: unknown
    }
    if (typeof raw.completedAt !== 'number' || !Number.isFinite(raw.completedAt)) {
      return Number.POSITIVE_INFINITY
    }
    return Math.max(0, now - raw.completedAt)
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

export async function recordRestartCompleted(
  configDir: string,
  completedAt = Date.now(),
): Promise<void> {
  await writeJsonAtomic(lastPath(configDir), {
    version: RESTART_INTENT_VERSION,
    completedAt,
  }).catch(() => undefined)
}

/**
 * The supervisor is an inline program, not an asset: the host may be running
 * from a build directory that the next release replaces, and a separate script
 * file would be one more thing the installer has to copy in lockstep.
 *
 * It waits for the old pid to die AND the port to be released before starting
 * the replacement, so a lingering graceful shutdown cannot produce a second
 * host that loses the EADDRINUSE race.
 */
const SUPERVISOR_SCRIPT = `
const fs = require('node:fs')
const net = require('node:net')
const { spawn } = require('node:child_process')
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
// A process that exited but was never reaped still answers kill(pid, 0): the
// desktop shell owns this host as a std::process::Child and only calls
// try_wait when it restarts the app, so the old host usually IS such a zombie
// by the time this supervisor looks. On Linux /proc states it outright.
const alive = (pid) => {
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8')
    // Field 3, after the parenthesised command (which may contain spaces).
    const state = stat.charAt(stat.lastIndexOf(')') + 2)
    return state !== 'Z' && state !== 'X'
  } catch {
    // No /proc entry (or another platform): fall back to the signal probe.
  }
  try { process.kill(pid, 0); return true } catch { return false }
}
const fail = (code, message) => {
  process.stderr.write('[tui-host-restart] ' + message + '\\n')
  process.exit(code)
}
const listening = (port) => new Promise((done) => {
  const socket = net.connect({ host: '127.0.0.1', port })
  let settled = false
  const finish = (open) => {
    if (settled) return
    settled = true
    socket.destroy()
    done(open)
  }
  socket.once('connect', () => finish(true))
  socket.once('error', () => finish(false))
  socket.setTimeout(400, () => finish(false))
})
;(async () => {
  const spec = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'))
  const budget = spec.deadlineMs || 60000
  const deadline = Date.now() + budget
  while (alive(spec.oldPid)) {
    if (Date.now() > deadline) {
      fail(2, 'old host pid ' + spec.oldPid + ' still alive after ' + budget + 'ms; replacement not started')
    }
    await sleep(100)
  }
  while (await listening(spec.port)) {
    if (Date.now() > deadline) {
      fail(3, 'port ' + spec.port + ' still held after ' + budget + 'ms; replacement not started')
    }
    await sleep(100)
  }
  const child = spawn(spec.execPath, spec.execArgv.concat([spec.entry]), {
    cwd: spec.cwd,
    env: spec.env,
    detached: true,
    stdio: 'inherit',
    windowsHide: true,
  })
  child.unref()
  if (!child.pid) fail(4, 'replacement host failed to spawn (' + spec.execPath + ' ' + spec.entry + ')')
  process.stderr.write('[tui-host-restart] spawned replacement host pid ' + child.pid + '\\n')
  process.exit(0)
})().catch((err) => {
  process.stderr.write('[tui-host-restart] supervisor failed: ' + (err && err.stack || err) + '\\n')
  process.exit(5)
})
`.trim()

export async function writeSupervisorSpec(
  configDir: string,
  spec: RestartSupervisorSpec,
): Promise<string> {
  const path = specPath(configDir)
  await writeJsonAtomic(path, spec)
  return path
}

/**
 * Start the supervisor and resolve once node has actually exec'd it. A spawn
 * that fails asynchronously (missing loader, ENOENT) must return `false` here —
 * the host is about to exit on the strength of this answer.
 */
export function spawnRestartSupervisor(specFile: string, logPath: string): Promise<boolean> {
  let fd: number | undefined
  try {
    fd = openSync(logPath, 'a')
    const child = spawn(process.execPath, ['-e', SUPERVISOR_SCRIPT, specFile], {
      detached: true,
      stdio: ['ignore', fd, fd],
      windowsHide: true,
    })
    child.unref()
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(child.pid !== undefined), 300)
      timer.unref?.()
      child.once('spawn', () => {
        clearTimeout(timer)
        resolve(true)
      })
      child.once('error', () => {
        clearTimeout(timer)
        resolve(false)
      })
    })
  } catch {
    return Promise.resolve(false)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* the child owns the dup now */
      }
    }
  }
}

export interface HostRestartControllerDeps {
  configDir: string
  port: number
  instance: string
  pid: number
  /** Absolute path of the script the supervisor will run again; '' disables restart. */
  entry: string
  execPath?: string
  execArgv?: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  now?: () => number
  /** Conversations with a run in flight, this one included. */
  liveRuns?: () => Promise<Array<{ sessionId: string }>>
  /** Labels of background tasks that would die with the process. */
  runningTasks?: () => string[]
  /** Ordered host shutdown; must eventually exit the process. */
  shutdown: () => void
  sleep?: (ms: number) => Promise<void>
  /** Defer the shutdown by a beat so the current SSE frame can reach the client. */
  schedule?: (fn: () => void, ms: number) => void
  spawnSupervisor?: (specFile: string, logPath: string) => Promise<boolean>
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((done) => {
    const timer = setTimeout(done, ms)
    timer.unref?.()
  })

const defaultSchedule = (fn: () => void, ms: number): void => {
  const timer = setTimeout(fn, ms)
  timer.unref?.()
}

/**
 * The `host::restart` port. Every refusal is a sentence the model can act on:
 * a restart that cannot happen has to explain what to do instead of silently
 * leaving the turn dangling.
 */
export function createHostRestartController(deps: HostRestartControllerDeps): HostRestartPort {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? defaultSleep
  const schedule = deps.schedule ?? defaultSchedule
  return {
    async restart(input) {
      if (!deps.entry) {
        return { ok: false, reason: '当前宿主无法定位自身入口文件，不能自动重启。' }
      }
      const at = now()
      const sinceLast = await lastRestartAgeMs(deps.configDir, at)
      if (sinceLast < HOST_RESTART_COOLDOWN_MS) {
        const seconds = Math.ceil((HOST_RESTART_COOLDOWN_MS - sinceLast) / 1000)
        return {
          ok: false,
          reason: `宿主刚重启过，请 ${seconds} 秒后再试。若插件没有生效，先说明原因再决定是否重复重启。`,
        }
      }
      if (await readRestartIntent(deps.configDir)) {
        return { ok: false, reason: '已有一个待处理的重启请求，宿主不会再排第二个。' }
      }
      const others = ((await deps.liveRuns?.()) ?? []).filter(
        (run) => run.sessionId !== input.sessionId,
      )
      if (others.length > 0) {
        return {
          ok: false,
          reason:
            `还有 ${others.length} 个会话正在运行，重启会直接中断它们。` +
            '先等这些会话结束或取消运行，再重启宿主。',
        }
      }
      const tasks = deps.runningTasks?.() ?? []
      if (tasks.length > 0) {
        const shown = tasks.slice(0, 3).join('、')
        const more = tasks.length > 3 ? ` 等 ${tasks.length} 个` : ''
        return {
          ok: false,
          reason: `还有后台任务在运行（${shown}${more}），重启会丢失它们的输出。先结束后台任务再重启。`,
        }
      }

      const intent: RestartIntent = {
        version: RESTART_INTENT_VERSION,
        sessionId: input.sessionId,
        requestId: input.requestId,
        ...(input.reason ? { reason: input.reason } : {}),
        port: deps.port,
        oldPid: deps.pid,
        oldInstance: deps.instance,
        createdAt: at,
      }
      try {
        await writeRestartIntent(deps.configDir, intent)
      } catch (err) {
        return {
          ok: false,
          reason: `写入重启记录失败：${err instanceof Error ? err.message : String(err)}`,
        }
      }

      const spec: RestartSupervisorSpec = {
        oldPid: deps.pid,
        port: deps.port,
        execPath: deps.execPath ?? process.execPath,
        execArgv: deps.execArgv ?? process.execArgv,
        entry: deps.entry,
        cwd: deps.cwd ?? process.cwd(),
        env: deps.env ?? process.env,
      }
      let specFile: string
      try {
        specFile = await writeSupervisorSpec(deps.configDir, spec)
      } catch (err) {
        await clearRestartIntent(deps.configDir)
        return {
          ok: false,
          reason: `写入重启监督配置失败：${err instanceof Error ? err.message : String(err)}`,
        }
      }

      const spawnSupervisor = deps.spawnSupervisor ?? spawnRestartSupervisor
      const armed = await spawnSupervisor(specFile, hostRestartLogPath(deps.configDir))
      if (!armed) {
        await clearRestartIntent(deps.configDir)
        return {
          ok: false,
          reason: `重启监督进程没有启动（详见 ${hostRestartLogPath(deps.configDir)}），宿主继续运行。`,
        }
      }

      // Give the current SSE frame a moment to reach the client, then stop.
      schedule(deps.shutdown, 200)
      // Reaching this line means the shutdown did not exit the process: say so
      // instead of letting the model assume a restart happened.
      await sleep(EXIT_GRACE_MS)
      await clearRestartIntent(deps.configDir)
      return { ok: false, reason: '宿主未在预期时间内退出，重启已取消，宿主仍在运行。' }
    },
  }
}

export interface RestartReportInput {
  intent: RestartIntent
  instance: string
  pid: number
  elapsedMs: number
  pluginFiles: Array<{ name: string; state: string; reason?: string }>
  servers: Array<{ name: string; state: string; enabled: boolean }>
  toolCount: number
}

/** The tool result the replacement host feeds back into the waiting turn. */
export function buildRestartReport(input: RestartReportInput): string {
  const files = input.pluginFiles
  const loaded = files.filter((file) => file.state === 'loaded').length
  const disabled = files.filter((file) => file.state === 'disabled').length
  const failed = files.filter((file) => file.state === 'failed')
  const servers = input.servers
  const active = servers.filter((server) => server.state === 'active').length
  const errored = servers.filter((server) => server.state === 'error')
  const seconds = Math.max(0, Math.floor(input.elapsedMs / 1000))
  const lines = [
    `TUI 宿主已重启（实例 ${input.instance}，pid ${input.pid}），从发起到新宿主监听用时 ${seconds}s。`,
    `插件文件 ${files.length} 个：已加载 ${loaded}，停用 ${disabled}，失败 ${failed.length}；` +
      `工具服务器 ${servers.length} 个（在线 ${active}），当前可用工具 ${input.toolCount} 个。`,
  ]
  if (input.intent.reason) lines.push(`重启原因：${input.intent.reason}`)
  if (failed.length > 0) {
    lines.push(
      `加载失败的插件：${failed
        .map((file) => `${file.name}${file.reason ? `（${file.reason}）` : ''}`)
        .join('；')}`,
    )
  }
  if (errored.length > 0) {
    lines.push(`启动失败的工具服务器：${errored.map((server) => server.name).join('、')}`)
  }
  return lines.join('\n')
}

export interface RestartWakeDeps {
  configDir: string
  port: number
  instance: string
  pid: number
  wakeAfterRestart: (input: RestartWakeInput) => Promise<RestartWakeOutcome>
  /** Describes what the new process loaded; built here so the host owns the facts. */
  describe: (intent: RestartIntent, elapsedMs: number) => string
  now?: () => number
  log?: (line: string) => void
}

/**
 * Boot-time half: if this process was started by a supervisor, answer the tool
 * call the old host died inside. Runs BEFORE stale-plan resumption — waking the
 * conversation rebuilds its own run state, and a plan resume in the same
 * session would collide with it.
 */
export async function resumeRestartWake(deps: RestartWakeDeps): Promise<boolean> {
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const claim = await claimRestartIntent(deps.configDir)
  if (claim.status === 'none') return false
  if (claim.status === 'unreadable') {
    log('[tui-host] discarded an unreadable restart intent')
    return false
  }
  const { intent } = claim
  if (intent.port !== deps.port) {
    // Another host on the same config directory owns this restart.
    await releaseRestartIntent(deps.configDir, intent)
    return false
  }
  const age = now() - intent.createdAt
  if (age < 0 || age > RESTART_WAKE_MAX_AGE_MS) {
    await clearClaimedRestartIntent(deps.configDir)
    log(`[tui-host] discarded a stale restart intent (${Math.round(age / 1000)}s old)`)
    return false
  }
  try {
    const result = deps.describe(intent, age)
    const outcome = await deps.wakeAfterRestart({
      sessionId: intent.sessionId,
      result,
      elapsedMs: age,
      instance: deps.instance,
    })
    await recordRestartCompleted(deps.configDir, now())
    await clearClaimedRestartIntent(deps.configDir)
    log(
      outcome === 'started'
        ? `[tui-host] restarted from pid ${intent.oldPid}; conversation ${intent.sessionId} resumed`
        : `[tui-host] restarted from pid ${intent.oldPid}; conversation ${intent.sessionId} had nothing to resume`,
    )
    return outcome === 'started'
  } catch (err) {
    await recordRestartCompleted(deps.configDir, now())
    await clearClaimedRestartIntent(deps.configDir)
    log(
      `[tui-host] restart wake failed for ${intent.sessionId}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
    return false
  }
}

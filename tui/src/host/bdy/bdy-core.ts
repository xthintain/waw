// Lifecycle for the native/bdy-core child process used by the desktop's
// project timeline. One process per host, spawned lazily; every call is queued
// because the Go side already serialises tree operations behind one mutex.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { wawExtrasDir } from '../desktop-plugins.js'
import { BdyRpcClient, BdyTimeoutError } from './bdy-rpc.js'

/** stderr fields worth keeping when go reports progress; everything else is noise. */
const LOG_FIELDS = [
  'op',
  'outcome',
  'phase',
  'errorKind',
  'errorCode',
  'httpStatus',
  'attempt',
  'size',
  'ms',
] as const

function binaryName(): string {
  return process.platform === 'win32' ? 'bdy-core.exe' : 'bdy-core'
}

/**
 * How to start the configured binary.
 *
 * `BDY_CORE_BIN` is also a development/test knob that may point at a script; a
 * `.mjs` is not a Windows executable, and CreateProcess rejects it. Run it
 * through the current Node there instead of failing to spawn.
 */
function binLaunch(bin: string): { executable: string; args: string[] } {
  if (process.platform === 'win32' && /\.(mjs|cjs|js)$/i.test(bin)) {
    return { executable: process.execPath, args: [bin] }
  }
  return { executable: bin, args: [] }
}

/**
 * Where the Go binary lives. The Tauri shell starts the host with its cwd set
 * to <repo>/tui, so the repository-relative candidates cover the checkout; the
 * installed app has no checkout, and `scripts/install-extras.mjs` drops the
 * binary in `$WAW_EXTRAS_DIR/bin` instead of inside the app bundle.
 */
export function resolveBdyBinary(cwd: string = process.cwd()): string | null {
  const fromEnv = process.env.BDY_CORE_BIN
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const name = binaryName()
  const resources = process.env.WAW_RESOURCES_DIR?.trim()
  const candidates = [
    resolve(cwd, '..', 'native', 'bdy-core', 'dist', name),
    resolve(cwd, 'native', 'bdy-core', 'dist', name),
    resolve(cwd, '..', '..', 'native', 'bdy-core', 'dist', name),
    resolve(cwd, 'native', 'bdy-core', name),
    ...(resources
      ? [resolve(resources, 'bin', name), resolve(resources, 'resources', 'bin', name)]
      : []),
    // Bundled host cwd is `<resources>/host`, so the sidecar is one level up.
    resolve(cwd, '..', 'bin', name),
    resolve(cwd, 'bin', name),
    resolve(cwd, '..', 'resources', 'bin', name),
    join(wawExtrasDir(), 'bin', name),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

/** A compact, non-spammy rendering of one Go stderr line. */
export function summarizeBdyLog(line: string): string | null {
  const text = line.trim()
  if (!text) return null
  let parsed: Record<string, unknown> | null = null
  try {
    const value = JSON.parse(text) as unknown
    if (value && typeof value === 'object') parsed = value as Record<string, unknown>
  } catch {
    parsed = null
  }
  if (!parsed) return `bdy-core: ${text.slice(0, 300)}`
  const kept: string[] = []
  for (const field of LOG_FIELDS) {
    const value = parsed[field]
    if (value !== undefined && value !== null && value !== '')
      kept.push(`${field}=${String(value)}`)
  }
  const message = typeof parsed['msg'] === 'string' ? parsed['msg'] : ''
  const body = [kept.join(' '), message].filter(Boolean).join(' ')
  return body ? `bdy-core: ${body.slice(0, 300)}` : null
}

export interface BdyTransport {
  call<T>(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; recycleOnTimeout?: boolean },
  ): Promise<T>
  stopAndWait(): Promise<void>
}

export class BdyCore {
  private child: ChildProcessWithoutNullStreams | null = null
  private rpc: BdyRpcClient | null = null
  /** Tail of the shared queue; every call runs after the previous one settles. */
  private queue: Promise<unknown> = Promise.resolve()
  private lastError = ''

  constructor(
    private readonly configDir: string,
    private readonly transport?: BdyTransport,
  ) {}

  available(): boolean {
    return resolveBdyBinary() !== null
  }

  /** Why the last spawn failed, for the route to surface instead of a bare timeout. */
  unavailableReason(): string {
    if (this.available()) return this.lastError
    const how = process.platform === 'win32' ? 'pnpm build:bdy-core:win' : 'pnpm build:bdy-core'
    return `bdy-core 未构建，先跑 ${how}（或设置 BDY_CORE_BIN）`
  }

  async call<T>(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; recycleOnTimeout?: boolean },
  ): Promise<T> {
    const run = async (): Promise<T> => {
      try {
        return await this.callNow<T>(method, params, opts)
      } catch (error) {
        // Go blocks the whole process on one in-flight request (and has no HTTP
        // timeout of its own), so a timed-out call may still be holding the
        // mutex. Only a fresh child clears it. Recycling happens inside the
        // queue, before the next call can reach the wedged process.
        if (opts?.recycleOnTimeout && error instanceof BdyTimeoutError) {
          await this.stopAndWait()
          throw new Error('百度网盘请求超时，已重启同步进程；项目时间线未受影响，请重试。')
        }
        throw error
      }
    }
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => undefined)
    return next
  }

  /**
   * Kill the child and wait for it to be gone.
   *
   * Writing the credential file must not race a background flush that loaded
   * the old config and would `Save()` it back over the app keys, so callers
   * await this before touching the file. The next `call` spawns a new child.
   */
  async stopAndWait(): Promise<void> {
    if (this.transport) {
      await this.transport.stopAndWait()
      return
    }
    this.rpc?.close()
    this.rpc = null
    const child = this.child
    this.child = null
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* already gone */
        }
        // Normally the exit event wins; this is only a floor for a child that
        // ignores SIGKILL (e.g. stuck in uninterruptible I/O).
        setTimeout(finish, 500)
      }, 2_000)
      child.once('exit', finish)
      try {
        child.kill('SIGTERM')
      } catch {
        finish()
      }
    })
  }

  private async callNow<T>(
    method: string,
    params: unknown,
    opts?: { timeoutMs?: number; recycleOnTimeout?: boolean },
  ): Promise<T> {
    if (this.transport) return this.transport.call<T>(method, params, opts)
    this.ensureStarted()
    if (!this.rpc) throw new Error(this.unavailableReason())
    return (await this.rpc.call(method, params, opts)) as T
  }

  private ensureStarted(): void {
    if (this.rpc && this.child && !this.child.killed) return
    const bin = resolveBdyBinary()
    if (!bin) throw new Error(this.unavailableReason())
    const configHome = join(this.configDir, 'bdy')
    mkdirSync(configHome, { recursive: true })
    const launch = binLaunch(bin)
    const child = spawn(launch.executable, launch.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, BDY_CONFIG_HOME: configHome },
      windowsHide: true,
    })
    // stdout is protocol-only; diagnostics arrive on stderr as pino JSON.
    createInterface({ input: child.stderr }).on('line', (line) => {
      const summary = summarizeBdyLog(line)
      if (summary) process.stderr.write(`${summary}\n`)
    })
    child.on('exit', () => {
      // A deliberate `stopAndWait` already detached this child; reporting its
      // exit as a failure would show a stale error on the next call.
      if (this.child !== child) return
      this.lastError = 'bdy-core 进程已退出，下一次操作会重新拉起'
      this.rpc?.close()
      this.rpc = null
      this.child = null
    })
    child.on('error', (error) => {
      if (this.child !== child) return
      this.lastError = `bdy-core 启动失败：${error.message}`
      this.rpc?.close()
      this.rpc = null
      this.child = null
    })
    this.child = child
    this.rpc = new BdyRpcClient(child.stdin, child.stdout, 'bdy-core-token')
  }
}

const clients = new Map<string, BdyCore>()

/** One child per host process, keyed by config dir (the host has exactly one). */
export function bdyCoreFor(configDir: string, transport?: BdyTransport): BdyCore {
  let client = clients.get(configDir)
  if (!client) {
    client = new BdyCore(configDir, transport)
    clients.set(configDir, client)
  }
  return client
}

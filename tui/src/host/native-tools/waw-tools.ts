// Lifecycle for the Rust `native/waw-tools` sidecar.
//
// One process per host, spawned lazily on the first call. The framing is the
// same 4-byte big-endian length + JSON body used by bdy-core, but calls are
// NOT queued: the Rust side runs each call on its own thread, and a slow
// `code::map` must not block an unrelated `fs::read_file`.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { CallToolResult } from '../../agent/types.js'
import { wawExtrasDir } from '../desktop-plugins.js'

const MAX_FRAME = 16 << 20
const DEFAULT_TIMEOUT_MS = 60_000
/** F35: bounded wait for the sidecar to acknowledge `shutdown` and exit. */
export const WAW_TOOLS_SHUTDOWN_TIMEOUT_MS = 1_500

type RpcResponse = {
  id: string
  ok: boolean
  result?: unknown
  error?: string
}

type Pending = {
  resolve: (response: RpcResponse) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

/** A single sidecar connection; the lifecycle wrapper owns restart policy. */
class WawToolsRpc {
  private buffer = Buffer.alloc(0)
  private readonly pending = new Map<string, Pending>()
  private closed = false

  constructor(
    private readonly stdin: Writable,
    stdout: Readable,
    private readonly token: string,
  ) {
    stdout.on('data', (chunk: Buffer) => this.onData(chunk))
    stdout.on('end', () => this.failAll(new Error('waw-tools stdout ended')))
    stdout.on('error', (error) => {
      this.failAll(error instanceof Error ? error : new Error(String(error)))
    })
  }

  async call(
    method: string,
    params?: unknown,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.closed) throw new Error('waw-tools rpc closed')
    if (signal?.aborted) throw new Error('aborted')
    const id = randomUUID()
    const response = await new Promise<RpcResponse>((resolve, reject) => {
      let settled = false
      const onAbort = (): void => {
        // Do not reject here: the TS runner turns an abort into a `timedOut`
        // result, and the Rust side reports the same sentence after it kills
        // the process group. Rejecting early would change what the model sees.
        this.cancel(id)
      }
      const timer = setTimeout(() => {
        if (settled) return
        cleanup()
        this.pending.delete(id)
        this.cancel(id)
        reject(new Error(`${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      const cleanup = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      this.pending.set(id, {
        resolve: (value) => {
          cleanup()
          resolve(value)
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
        timer,
      })
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) onAbort()
      const body = Buffer.from(
        JSON.stringify({
          id,
          method,
          token: this.token,
          ...(params === undefined ? {} : { params }),
        }),
        'utf8',
      )
      if (body.length > MAX_FRAME) {
        this.pending.delete(id)
        cleanup()
        reject(new Error(`waw-tools frame too large (${body.length} bytes)`))
        return
      }
      const header = Buffer.alloc(4)
      header.writeUInt32BE(body.length, 0)
      try {
        this.stdin.write(Buffer.concat([header, body]))
      } catch (error) {
        this.pending.delete(id)
        cleanup()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    if (!response.ok) throw new Error(response.error || `${method} failed`)
    return response.result
  }

  /** Ask the sidecar to stop one in-flight call; the call itself still resolves. */
  private cancel(id: string): void {
    if (this.closed) return
    const body = Buffer.from(
      JSON.stringify({ id: randomUUID(), method: 'cancel', token: this.token, params: { id } }),
      'utf8',
    )
    const header = Buffer.alloc(4)
    header.writeUInt32BE(body.length, 0)
    try {
      this.stdin.write(Buffer.concat([header, body]))
    } catch {
      // The pending call will fail through stdout/close or its timeout.
    }
  }

  close(): void {
    this.closed = true
    this.failAll(new Error('waw-tools rpc closed'))
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      if (this.buffer.length < 4) return
      const size = this.buffer.readUInt32BE(0)
      if (size <= 0 || size > MAX_FRAME) {
        this.failAll(new Error(`invalid waw-tools frame size ${size}`))
        return
      }
      if (this.buffer.length < 4 + size) return
      const body = this.buffer.subarray(4, 4 + size)
      this.buffer = this.buffer.subarray(4 + size)
      let response: RpcResponse
      try {
        response = JSON.parse(body.toString('utf8')) as RpcResponse
      } catch {
        // A malformed frame cannot be matched to a request; the caller's
        // timeout is the only way out, so keep reading.
        continue
      }
      const pending = this.pending.get(response.id)
      if (!pending) continue
      this.pending.delete(response.id)
      clearTimeout(pending.timer)
      pending.resolve(response)
    }
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}

export type WawToolsCallOptions = {
  workspaceRoot: string
  sessionId?: string | null
  /** Extra host data a tool needs (currently `skill::read` metadata). */
  host?: Record<string, unknown>
  signal?: AbortSignal
  timeoutMs?: number
}

function binaryName(): string {
  return process.platform === 'win32' ? 'waw-tools.exe' : 'waw-tools'
}

/**
 * Binary search order mirrors bdy-core: explicit env, checkout, extras.
 * The extra `target/release` entry keeps `cargo run` usable without a build
 * script step, while `dist/` is what the installer copies.
 */
export function resolveWawToolsBinary(cwd: string = process.cwd()): string | null {
  const fromEnv = process.env.WAW_TOOLS_BIN?.trim()
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const name = binaryName()
  const resources = process.env.WAW_RESOURCES_DIR?.trim()
  const candidates = [
    resolve(cwd, '..', 'native', 'waw-tools', 'dist', name),
    resolve(cwd, 'native', 'waw-tools', 'dist', name),
    resolve(cwd, '..', '..', 'native', 'waw-tools', 'dist', name),
    resolve(cwd, '..', 'native', 'waw-tools', 'target', 'release', name),
    resolve(cwd, 'native', 'waw-tools', 'target', 'release', name),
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

export type WawToolsOptions = {
  /** Initial canonical workspace roots enforced by the sidecar via `hello`. */
  allowedRoots?: string[]
}

/**
 * The host-facing port for `native/waw-tools`.
 *
 * `available()` never spawns: the boot path asks it to decide whether to install
 * the Rust handlers, and a missing binary must leave the TS tools untouched.
 */
export class WawTools {
  private child: ChildProcessWithoutNullStreams | null = null
  private rpc: WawToolsRpc | null = null
  private reason = ''
  private readonly binary: string | null
  private readonly allowedRoots = new Set<string>()
  private strictRoots: boolean
  private helloSync: Promise<void> | null = null

  constructor(binary: string | null = resolveWawToolsBinary(), opts?: WawToolsOptions) {
    this.binary = binary
    this.strictRoots = opts?.allowedRoots !== undefined
    if (opts?.allowedRoots) {
      for (const root of opts.allowedRoots) {
        const trimmed = root.trim()
        if (trimmed) this.allowedRoots.add(resolve(trimmed))
      }
    }
    if (!binary) this.reason = 'waw-tools binary not found'
  }

  /**
   * Register a trusted workspace root with the sidecar. Calling this enables
   * strict root enforcement on the current child (and every future respawn).
   */
  async allowRoot(root: string): Promise<void> {
    const trimmed = root.trim()
    if (!trimmed) return
    this.strictRoots = true
    const abs = resolve(trimmed)
    this.allowedRoots.add(abs)
    const rpc = this.rpc
    if (!rpc) return
    const pendingHello = this.helloSync
    if (pendingHello) await pendingHello
    // If the sidecar respawned while awaiting hello, the new child's helloSync
    // already carries `abs` from `this.allowedRoots`.
    if (this.rpc !== rpc) {
      if (this.helloSync) await this.helloSync
      return
    }
    await rpc.call('allow_root', { root: abs })
  }

  available(): boolean {
    return this.binary !== null
  }

  unavailableReason(): string {
    return this.reason
  }

  supports(_name: string): boolean {
    // All 62 tools in NATIVE_TOOL_NAMES now have cross-platform parity coverage
    // across both POSIX and Windows (pwsh/curl.exe/git/bdy-core.exe).
    return true
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    opts: WawToolsCallOptions,
  ): Promise<CallToolResult> {
    if (!this.binary) throw new Error(this.reason || 'waw-tools unavailable')
    if (opts.signal?.aborted) throw new Error('aborted')
    const rpc = this.ensure()
    if (this.helloSync) await this.helloSync
    const result = await rpc.call(
      'call',
      {
        name,
        args,
        workspaceRoot: opts.workspaceRoot,
        ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
        ...(opts.host ? { host: opts.host } : {}),
      },
      opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      opts.signal,
    )
    return asCallToolResult(name, result)
  }

  /** RPC for the shell-job primitives; they are not tools and have no `call` shape. */
  async request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.binary) throw new Error(this.reason || 'waw-tools unavailable')
    if (signal?.aborted) throw new Error('aborted')
    const rpc = this.ensure()
    if (this.helloSync) await this.helloSync
    return rpc.call(method, params, timeoutMs, signal)
  }

  close(): void {
    const rpc = this.rpc
    const child = this.child
    this.rpc = null
    this.child = null
    this.helloSync = null
    if (!rpc && !child) return
    // Kick off the graceful shutdown synchronously (the RPC frame is written
    // before the first await), without blocking the caller's shutdown path.
    void shutdownWawToolsSidecar(rpc, child).catch(() => {})
  }

  private ensure(): WawToolsRpc {
    if (this.rpc) return this.rpc
    if (!this.binary) throw new Error(this.reason || 'waw-tools unavailable')
    const token = randomUUID()
    const child = spawn(this.binary, ['--token', token], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim()
      if (text) process.stderr.write(`waw-tools: ${text.slice(0, 500)}\n`)
    })
    child.on('error', (error) => {
      this.reason = `waw-tools spawn failed: ${error.message}`
      this.rpc?.close()
      this.rpc = null
      this.child = null
      this.helloSync = null
    })
    child.on('exit', (code, signal) => {
      this.reason = `waw-tools exited (${signal ?? code ?? 'unknown'})`
      this.rpc?.close()
      this.rpc = null
      this.child = null
      this.helloSync = null
    })
    const rpc = new WawToolsRpc(child.stdin, child.stdout, token)
    this.child = child
    this.rpc = rpc
    if (this.strictRoots) {
      const helloPromise = rpc
        .call('hello', { allowedRoots: [...this.allowedRoots] })
        .then(() => undefined)
      // Fail closed if `hello` rejects so a live sidecar is never left in
      // permissive mode; callers awaiting `helloSync` still observe the error.
      helloPromise.catch(() => {
        if (this.rpc === rpc) {
          this.rpc = null
          this.child = null
          this.helloSync = null
          rpc.close()
          try {
            child.kill()
          } catch {
            /* already gone */
          }
        }
      })
      this.helloSync = helloPromise
    } else {
      this.helloSync = null
    }
    return rpc
  }
}

export type WawToolsShutdownOutcome = 'exited' | 'killed' | 'acked'

type ShutdownRpc = {
  call(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
  close(): void
}

type ShutdownChild = {
  kill(signal?: NodeJS.Signals | number): unknown
  readonly killed?: boolean
  readonly exitCode?: number | null
  once?(event: 'exit', listener: (...args: unknown[]) => void): unknown
  off?(event: 'exit', listener: (...args: unknown[]) => void): unknown
  removeListener?(event: 'exit', listener: (...args: unknown[]) => void): unknown
}

function forceKillChild(child: ShutdownChild | null): void {
  if (!child || child.killed || child.exitCode != null) return
  try {
    child.kill('SIGKILL')
  } catch {
    /* already gone */
  }
}

/**
 * F35: ask `native/waw-tools` to shut down cleanly (it terminates all managed
 * background shell jobs and acks), wait for the child to exit, and force-kill
 * only if the short deadline expires. The shutdown frame is written
 * synchronously before the returned promise settles.
 */
export function shutdownWawToolsSidecar(
  rpc: ShutdownRpc | null,
  child: ShutdownChild | null,
  timeoutMs = WAW_TOOLS_SHUTDOWN_TIMEOUT_MS,
): Promise<WawToolsShutdownOutcome> {
  return new Promise((resolve) => {
    let settled = false
    const timer: { id?: NodeJS.Timeout } = {}
    const detach = (): void => {
      if (!child) return
      if (typeof child.off === 'function') child.off('exit', onExit)
      else if (typeof child.removeListener === 'function') child.removeListener('exit', onExit)
    }
    function onExit(): void {
      finish('exited')
    }
    function finish(outcome: WawToolsShutdownOutcome): void {
      if (settled) return
      settled = true
      if (timer.id) clearTimeout(timer.id)
      detach()
      rpc?.close()
      if (outcome === 'killed') forceKillChild(child)
      resolve(outcome)
    }

    if (!rpc) {
      finish(child ? 'killed' : 'acked')
      return
    }
    if (!child) {
      let pending: Promise<unknown>
      try {
        pending = rpc.call('shutdown', {}, timeoutMs)
      } catch {
        finish('acked')
        return
      }
      pending.then(
        () => finish('acked'),
        () => finish('acked'),
      )
      return
    }
    if (child.exitCode != null) {
      finish('exited')
      return
    }
    child.once?.('exit', onExit)
    timer.id = setTimeout(() => finish('killed'), timeoutMs)
    let pending: Promise<unknown>
    try {
      pending = rpc.call('shutdown', {}, timeoutMs)
    } catch {
      finish('killed')
      return
    }
    pending.then(
      () => {
        // Ack received. Keep waiting for the child's own exit until the deadline;
        // the timer force-kills it if it lingers.
      },
      () => {
        if (!settled) finish('killed')
      },
    )
  })
}

function asCallToolResult(name: string, value: unknown): CallToolResult {
  if (!value || typeof value !== 'object') {
    throw new Error(`waw-tools ${name} returned a non-object result`)
  }
  const result = value as Partial<CallToolResult>
  if (!Array.isArray(result.content)) {
    throw new Error(`waw-tools ${name} returned without content`)
  }
  return {
    content: result.content,
    // `misc::echo` omits isError on the wire; preserve that instead of
    // normalizing it to false, or the Rust result is not the same shape.
    ...(result.isError === undefined ? {} : { isError: result.isError === true }),
  }
}

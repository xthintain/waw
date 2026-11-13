// SSH / 本机管道：安装并拉起 Go remote agent，连接池 + RPC。
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import type {
  CreateRemoteTargetRequest,
  RemoteConnectionStatus,
  RemoteTarget,
  RemoteTargetTestResult,
  UpdateRemoteTargetRequest,
} from '@desktop/shared-types'
import { PrismaService } from '@desktop/host/db/prisma.service'
import { rootLogger } from '@desktop/shared/logger'
import { RemoteRpcClient } from './remote-rpc.client'
import { RemoteTargetsStore } from './remote-targets.store'
import { RemoteAgentHub } from './remote-agent-hub'

const log = rootLogger.child({ module: 'ssh-remote' })

type LiveConn = {
  targetId: string
  child: ChildProcessWithoutNullStreams
  rpc: RemoteRpcClient
  token: string
  status: RemoteConnectionStatus
  lastError?: string
  hostname?: string
}

function defaultBinaryPath(): string {
  const env = process.env.WAW_REMOTE_AGENT_BIN?.trim()
  if (env) return resolve(env)
  const bases = [
    resolve(process.cwd(), 'native/waw-remote-agent/dist/waw-remote-agent'),
    resolve(process.cwd(), '../native/waw-remote-agent/dist/waw-remote-agent'),
    resolve(__dirname, '../../../../native/waw-remote-agent/dist/waw-remote-agent'),
  ]
  // win32 本地运行需 .exe（build.ps1 默认产出）优先；无后缀保留兜底——ssh 远端是 Linux，scp 用的
  // 交叉构建产物（$env:GOOS=linux 时 build.ps1 产出 dist/waw-remote-agent 无后缀）同样走此处。
  const candidates =
    process.platform === 'win32' ? [...bases.map((b) => `${b}.exe`), ...bases] : bases
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return candidates[0]!
}

function remoteInstallPath(): string {
  return process.env.WAW_REMOTE_AGENT_REMOTE_PATH?.trim() || '~/.waw/bin/waw-remote-agent'
}

@Injectable()
export class SshRemoteService implements OnModuleInit, OnModuleDestroy {
  private readonly store: RemoteTargetsStore
  private readonly pool = new Map<string, LiveConn>()

  constructor(
    private readonly hub: RemoteAgentHub,
    @Optional() prisma?: PrismaService,
  ) {
    this.store = new RemoteTargetsStore(prisma)
  }

  async onModuleInit(): Promise<void> {
    await this.store.ready()
  }

  listTargets(): RemoteTarget[] {
    return this.store.list()
  }

  getTarget(id: string): RemoteTarget | undefined {
    return this.store.get(id)
  }

  createTarget(body: CreateRemoteTargetRequest): RemoteTarget {
    return this.store.create(body)
  }

  updateTarget(id: string, body: UpdateRemoteTargetRequest): RemoteTarget | undefined {
    const next = this.store.update(id, body)
    if (next) void this.disconnect(id)
    return next
  }

  removeTarget(id: string): boolean {
    void this.disconnect(id)
    return this.store.remove(id)
  }

  connectionStatus(targetId: string): {
    status: RemoteConnectionStatus
    hostname?: string
    lastError?: string
  } {
    const target = this.store.get(targetId)
    if (target?.auth.kind === 'agentWs') {
      const s = this.hub.get(target.auth.agentId)
      return s
        ? { status: 'online', hostname: s.hostname }
        : { status: 'disconnected', lastError: 'agent offline' }
    }
    const c = this.pool.get(targetId)
    if (!c) return { status: 'disconnected' }
    return { status: c.status, hostname: c.hostname, lastError: c.lastError }
  }

  async testTarget(id: string): Promise<RemoteTargetTestResult> {
    const t0 = Date.now()
    const target = this.store.get(id)
    if (!target) {
      log.warn({ targetId: id }, 'ssh.test.notfound')
      return { ok: false, latencyMs: 0, message: 'not found' }
    }
    try {
      if (target.auth.kind === 'agentWs') {
        const resp = await this.hub.call(target.auth.agentId, 'ping', {}, { timeoutMs: 15_000 })
        if (!resp.ok) {
          log.warn({ targetId: id, error: resp.error }, 'ssh.test.failed')
          return { ok: false, latencyMs: Date.now() - t0, message: resp.error ?? 'ping failed' }
        }
        const result = resp.result as { hostname?: string }
        log.info({ targetId: id, ok: true, latencyMs: Date.now() - t0 }, 'ssh.test.done')
        return {
          ok: true,
          latencyMs: Date.now() - t0,
          message: 'ok',
          remoteHostname: result.hostname,
        }
      }
      const conn = await this.ensureConnected(id)
      const resp = await conn.rpc.call('ping', {}, { timeoutMs: 15_000 })
      if (!resp.ok) {
        log.warn({ targetId: id, error: resp.error }, 'ssh.test.failed')
        return { ok: false, latencyMs: Date.now() - t0, message: resp.error ?? 'ping failed' }
      }
      const result = resp.result as { hostname?: string }
      conn.hostname = result.hostname
      conn.status = 'online'
      log.info({ targetId: id, ok: true, latencyMs: Date.now() - t0 }, 'ssh.test.done')
      return {
        ok: true,
        latencyMs: Date.now() - t0,
        message: 'ok',
        remoteHostname: result.hostname,
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn({ targetId: id, err: message }, 'ssh.test.failed')
      return { ok: false, latencyMs: Date.now() - t0, message }
    }
  }

  async ensureConnected(targetId: string): Promise<LiveConn> {
    const target = this.store.get(targetId)
    if (!target) {
      log.warn({ targetId }, 'ssh.ensureConnected.notfound')
      throw new Error(`remote target not found: ${targetId}`)
    }
    if (target.auth.kind === 'agentWs') {
      log.warn({ targetId }, 'ssh.ensureConnected.agentWs-path')
      throw new Error('agentWs targets use RemoteAgentHub; call exec via hub path')
    }
    const existing = this.pool.get(targetId)
    if (existing && existing.status === 'online' && !existing.child.killed) {
      return existing
    }
    if (existing) {
      await this.disconnect(targetId)
    }
    const bin = defaultBinaryPath()
    if (!existsSync(bin)) {
      log.error({ targetId, bin }, 'ssh.ensureConnected.binary-missing')
      throw new Error(
        process.platform === 'win32'
          ? `waw-remote-agent binary missing: ${bin} (run native/waw-remote-agent/build.ps1, or pnpm build:remote-agent:win)`
          : `waw-remote-agent binary missing: ${bin} (run native/waw-remote-agent/build.sh)`,
      )
    }
    const token = randomBytes(24).toString('hex')
    const child =
      target.host === 'local' || target.auth.kind === 'local'
        ? this.spawnLocal(bin, target.remoteWorkspaceRoot, token)
        : await this.spawnSsh(target, bin, token)

    const rpc = new RemoteRpcClient(child.stdin, child.stdout, token)
    const conn: LiveConn = {
      targetId,
      child,
      rpc,
      token,
      status: 'connecting',
    }
    this.pool.set(targetId, conn)
    child.on('exit', (code, signal) => {
      log.warn({ targetId, code, signal }, 'remote agent exited')
      conn.status = 'error'
      conn.lastError = `exited code=${code} signal=${signal}`
      rpc.close()
      this.pool.delete(targetId)
    })
    child.stderr.on('data', (buf: Buffer) => {
      const msg = buf.toString('utf8').trim()
      if (msg) log.warn({ targetId, stderr: msg.slice(0, 500) }, 'remote agent stderr')
    })

    try {
      const ping = await rpc.call('ping', {}, { timeoutMs: 20_000 })
      if (!ping.ok) throw new Error(ping.error ?? 'ping failed')
      const result = ping.result as { hostname?: string }
      conn.hostname = result.hostname
      conn.status = 'online'
      log.info({ targetId }, 'ssh.ensureConnected.done')
      return conn
    } catch (err) {
      conn.status = 'error'
      conn.lastError = err instanceof Error ? err.message : String(err)
      log.error(
        { targetId, err: err instanceof Error ? err.message : String(err) },
        'ssh.ensureConnected.failed',
      )
      await this.disconnect(targetId)
      throw err
    }
  }

  async disconnect(targetId: string): Promise<void> {
    const conn = this.pool.get(targetId)
    if (!conn) return
    this.pool.delete(targetId)
    try {
      await conn.rpc.call('shutdown', {}, { timeoutMs: 2_000 })
    } catch {
      // ignore
    }
    conn.rpc.close()
    if (!conn.child.killed) {
      conn.child.kill('SIGTERM')
    }
    log.info({ targetId }, 'ssh.disconnect.done')
  }

  async exec(
    targetId: string,
    command: string,
    opts?: { cwd?: string; timeoutMs?: number; signal?: AbortSignal },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const target = this.store.get(targetId)
    if (!target) {
      log.warn({ targetId }, 'ssh.exec.notfound')
      throw new Error(`remote target not found: ${targetId}`)
    }
    const timeoutMs = (opts?.timeoutMs ?? 30_000) + 5_000
    if (target.auth.kind === 'agentWs') {
      const resp = await this.hub.call(
        target.auth.agentId,
        'exec',
        {
          command,
          cwd: opts?.cwd ?? target.remoteWorkspaceRoot,
          timeoutMs: opts?.timeoutMs ?? 30_000,
        },
        { timeoutMs, signal: opts?.signal },
      )
      if (!resp.ok) {
        log.error({ targetId, err: resp.error ?? 'exec failed' }, 'ssh.exec.failed')
        throw new Error(resp.error ?? 'exec failed')
      }
      return resp.result as { stdout: string; stderr: string; exitCode: number }
    }
    const conn = await this.ensureConnected(targetId)
    const resp = await conn.rpc.call(
      'exec',
      {
        command,
        cwd: opts?.cwd ?? target.remoteWorkspaceRoot,
        timeoutMs: opts?.timeoutMs ?? 30_000,
      },
      { timeoutMs, signal: opts?.signal },
    )
    if (!resp.ok) {
      log.error({ targetId, err: resp.error ?? 'exec failed' }, 'ssh.exec.failed')
      throw new Error(resp.error ?? 'exec failed')
    }
    const result = resp.result as { stdout: string; stderr: string; exitCode: number }
    log.info({ targetId, exitCode: result.exitCode }, 'ssh.exec.done')
    return result
  }

  async readFile(targetId: string, path: string): Promise<string> {
    const target = this.store.get(targetId)
    if (target?.auth.kind === 'agentWs') {
      const resp = await this.hub.call(
        target.auth.agentId,
        'read_file',
        { path },
        { timeoutMs: 30_000 },
      )
      if (!resp.ok) {
        log.error({ targetId, err: resp.error ?? 'read_file failed' }, 'ssh.readFile.failed')
        throw new Error(resp.error ?? 'read_file failed')
      }
      return (resp.result as { content: string }).content
    }
    const conn = await this.ensureConnected(targetId)
    const resp = await conn.rpc.call('read_file', { path }, { timeoutMs: 30_000 })
    if (!resp.ok) {
      log.error({ targetId, err: resp.error ?? 'read_file failed' }, 'ssh.readFile.failed')
      throw new Error(resp.error ?? 'read_file failed')
    }
    return (resp.result as { content: string }).content
  }

  async writeFile(targetId: string, path: string, content: string, mkdir = true): Promise<void> {
    const target = this.store.get(targetId)
    if (target?.auth.kind === 'agentWs') {
      const resp = await this.hub.call(
        target.auth.agentId,
        'write_file',
        { path, content, mkdir },
        { timeoutMs: 30_000 },
      )
      if (!resp.ok) {
        log.error({ targetId, err: resp.error ?? 'write_file failed' }, 'ssh.writeFile.failed')
        throw new Error(resp.error ?? 'write_file failed')
      }
      return
    }
    const conn = await this.ensureConnected(targetId)
    const resp = await conn.rpc.call('write_file', { path, content, mkdir }, { timeoutMs: 30_000 })
    if (!resp.ok) {
      log.error({ targetId, err: resp.error ?? 'write_file failed' }, 'ssh.writeFile.failed')
      throw new Error(resp.error ?? 'write_file failed')
    }
  }

  async stat(
    targetId: string,
    path: string,
  ): Promise<{ path: string; size: number; isDir: boolean; mode: string; modTime: string }> {
    const target = this.store.get(targetId)
    if (target?.auth.kind === 'agentWs') {
      const resp = await this.hub.call(target.auth.agentId, 'stat', { path }, { timeoutMs: 30_000 })
      if (!resp.ok) {
        log.error({ targetId, err: resp.error ?? 'stat failed' }, 'ssh.stat.failed')
        throw new Error(resp.error ?? 'stat failed')
      }
      return resp.result as {
        path: string
        size: number
        isDir: boolean
        mode: string
        modTime: string
      }
    }
    const conn = await this.ensureConnected(targetId)
    const resp = await conn.rpc.call('stat', { path }, { timeoutMs: 30_000 })
    if (!resp.ok) {
      log.error({ targetId, err: resp.error ?? 'stat failed' }, 'ssh.stat.failed')
      throw new Error(resp.error ?? 'stat failed')
    }
    return resp.result as {
      path: string
      size: number
      isDir: boolean
      mode: string
      modTime: string
    }
  }

  private async callFs(
    targetId: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const target = this.store.get(targetId)
    if (target?.auth.kind === 'agentWs') {
      const resp = await this.hub.call(target.auth.agentId, method, params, { timeoutMs: 30_000 })
      if (!resp.ok) {
        log.error(
          { targetId, method, err: resp.error ?? `${method} failed` },
          `ssh.${method}.failed`,
        )
        throw new Error(resp.error ?? `${method} failed`)
      }
      return resp.result
    }
    const conn = await this.ensureConnected(targetId)
    const resp = await conn.rpc.call(method, params, { timeoutMs: 30_000 })
    if (!resp.ok) {
      log.error({ targetId, method, err: resp.error ?? `${method} failed` }, `ssh.${method}.failed`)
      throw new Error(resp.error ?? `${method} failed`)
    }
    return resp.result
  }

  async listDir(
    targetId: string,
    path: string,
  ): Promise<{
    path: string
    entries: Array<{ name: string; isDir: boolean; size?: number; modTime?: string }>
  }> {
    return (await this.callFs(targetId, 'list_dir', { path })) as {
      path: string
      entries: Array<{ name: string; isDir: boolean; size?: number; modTime?: string }>
    }
  }

  /**
   * `mkdir` and `move` are not worker methods: `exec` expresses both exactly
   * (`mkdir -p`, `mv`), so the worker stopped carrying a second implementation
   * with its own semantics. The jail they used to add was never a real boundary
   * — `exec` is arbitrary shell on the same account — and callers already
   * resolve paths inside the remote root before they get here.
   */
  async mkdir(targetId: string, path: string): Promise<{ path: string }> {
    await this.execChecked(targetId, `mkdir -p -- ${shellQuote(path)}`, 'mkdir')
    return { path }
  }

  async remove(targetId: string, path: string, recursive = false): Promise<{ path: string }> {
    // Kept as its own worker method: the "cannot remove a configured root"
    // guard has no shell equivalent, and `rm -rf .` is exactly the mistake it
    // exists to stop.
    return (await this.callFs(targetId, 'remove', { path, recursive })) as { path: string }
  }

  async move(targetId: string, from: string, to: string): Promise<{ from: string; to: string }> {
    await this.execChecked(targetId, `mv -- ${shellQuote(from)} ${shellQuote(to)}`, 'move')
    return { from, to }
  }

  /** exec, but a non-zero exit is an error — `exec` itself reports it as data. */
  private async execChecked(targetId: string, command: string, what: string): Promise<void> {
    const result = await this.exec(targetId, command)
    if (result.exitCode !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(0, 400)
      throw new Error(`${what} failed (${result.exitCode})${detail ? `: ${detail}` : ''}`)
    }
  }

  async onModuleDestroy(): Promise<void> {
    for (const id of [...this.pool.keys()]) {
      await this.disconnect(id)
    }
  }

  private spawnLocal(
    bin: string,
    workspace: string,
    token: string,
  ): ChildProcessWithoutNullStreams {
    return spawn(bin, ['--workspace', workspace, '--token', token], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
  }

  private async spawnSsh(
    target: RemoteTarget,
    localBin: string,
    token: string,
  ): Promise<ChildProcessWithoutNullStreams> {
    const remoteBin = remoteInstallPath()
    await this.scpInstall(target, localBin, remoteBin)
    const sshArgs = this.sshBaseArgs(target)
    const remoteCmd = `${remoteBin} --workspace ${shellQuote(target.remoteWorkspaceRoot)} --token ${shellQuote(token)}`
    // Login shell (fish/zsh/…) must not parse POSIX script — see remoteSh().
    sshArgs.push(this.sshDestination(target), remoteSh(remoteCmd))
    log.info({ targetId: target.id, dest: this.sshDestination(target) }, 'ssh spawn remote agent')
    return spawn('ssh', sshArgs, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  }

  private async scpInstall(
    target: RemoteTarget,
    localBin: string,
    remoteBin: string,
  ): Promise<void> {
    const dest = this.sshDestination(target)
    const remoteDir = remoteBin.includes('/')
      ? remoteBin.replace(/\/[^/]+$/, '')
      : join(homedir(), '.waw/bin')
    const remoteTmp = `${remoteBin}.new`
    // Skip when already installed; otherwise upload to .new then mv (avoid ETXTBSY).
    try {
      await this.runCmd('ssh', [
        ...this.sshBaseArgs(target),
        dest,
        remoteSh(`if test -x ${shellQuote(remoteBin)}; then exit 0; else exit 7; fi`),
      ])
      return
    } catch {
      /* missing → install */
    }
    await this.runCmd('ssh', [
      ...this.sshBaseArgs(target),
      dest,
      remoteSh(`mkdir -p ${shellQuote(remoteDir)}`),
    ])
    const scpArgs = [...this.scpBaseArgs(target), localBin, `${dest}:${remoteTmp}`]
    await this.runCmd('scp', scpArgs)
    await this.runCmd('ssh', [
      ...this.sshBaseArgs(target),
      dest,
      remoteSh(
        `chmod +x ${shellQuote(remoteTmp)} && mv -f ${shellQuote(remoteTmp)} ${shellQuote(remoteBin)}`,
      ),
    ])
  }

  private sshDestination(target: RemoteTarget): string {
    if (target.auth.kind === 'sshConfig') return target.auth.sshConfigHost
    if (target.auth.kind === 'local') return 'local'
    const user = target.user ? `${target.user}@` : ''
    return `${user}${target.host}`
  }

  private sshBaseArgs(target: RemoteTarget): string[] {
    const args = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15']
    if (target.auth.kind === 'privateKey') {
      args.push('-i', target.auth.privateKeyPath)
      if (target.port && target.port !== 22) args.push('-p', String(target.port))
    }
    return args
  }

  private scpBaseArgs(target: RemoteTarget): string[] {
    const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15']
    if (target.auth.kind === 'privateKey') {
      args.push('-i', target.auth.privateKeyPath)
      if (target.port && target.port !== 22) args.push('-P', String(target.port))
    }
    return args
  }

  private runCmd(cmd: string, args: string[]): Promise<void> {
    return new Promise((resolveP, reject) => {
      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      let err = ''
      child.stderr.on('data', (b: Buffer) => {
        err += b.toString('utf8')
      })
      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) resolveP()
        else {
          log.warn({ cmd, code, err: err.trim().slice(0, 400) }, 'ssh.runCmd.failed')
          reject(new Error(`${cmd} failed (${code}): ${err.trim().slice(0, 400)}`))
        }
      })
    })
  }
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** Absolute /bin/sh so fish/zsh/csh login shells only exec a path; body stays POSIX. */
function remoteSh(script: string): string {
  return `/bin/sh -c ${shellQuote(script)}`
}

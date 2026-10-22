// BdyCoreService：spawn native/bdy-core Go 二进制，经 stdio 4 字节长度前缀 JSON 帧通信。
// 复用 RemoteRpcClient 帧编解码 + spawn 生命周期（仿 ssh-remote.service.ts）。
// 生命周期：首次调用时惰性拉起；onModuleDestroy 关闭子进程。
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { RemoteRpcClient } from '@desktop/remote/remote-rpc.client'
import { layerLogger } from '@desktop/shared/logger'
import { ensureBdyConfigHome } from './bdy-config'
import { ingestBdyCoreLogLine } from './bdy-core-logs'

const log = layerLogger('bdy-core', 'remote', 'basic')

export interface BdyRpcResult {
  ok: boolean
  result?: unknown
  error?: string
}

@Injectable()
export class BdyCoreService implements OnModuleInit, OnModuleDestroy {
  private child: ChildProcessWithoutNullStreams | null = null
  private rpc: RemoteRpcClient | null = null
  private token = 'bdy-core-token'
  private started = false

  onModuleInit(): void {
    // 惰性拉起：不阻塞启动；首次调用 ensureStarted()
  }

  onModuleDestroy(): void {
    this.stop()
  }

  /** 拉起 bdy-core 子进程（若未启动）。 */
  private ensureStarted(): void {
    if (this.started && this.child && !this.child.killed) return
    const bin = this.resolveBinary()
    if (!bin) {
      throw new Error(
        process.platform === 'win32'
          ? 'bdy-core binary not found; run `pnpm build:bdy-core:win` (native/bdy-core/build.ps1) first'
          : 'bdy-core binary not found; run `pnpm build:bdy-core` (native/bdy-core/build.sh) first',
      )
    }
    log.info({ bin, event: 'bdy-core.spawn' }, 'bdy-core spawn')
    const configHome = ensureBdyConfigHome()
    this.child = spawn(bin, ['--token', this.token], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        BDY_CONFIG_HOME: configHome,
      },
      // 无控制台宿主（服务/守护）下静默启动，避免弹窗
      windowsHide: true,
    })
    createInterface({ input: this.child.stderr }).on('line', (line) => {
      ingestBdyCoreLogLine(line, log)
    })
    this.child.on('exit', (code, signal) => {
      log.warn({ code, signal, event: 'bdy-core.exit' }, 'bdy-core exited')
      this.rpc?.close()
      this.rpc = null
      this.started = false
      this.child = null
    })
    this.child.on('error', (err) => {
      log.error({ err: err.message, event: 'bdy-core.spawn.error' }, 'bdy-core spawn error')
      this.started = false
    })
    this.rpc = new RemoteRpcClient(this.child.stdin, this.child.stdout, this.token)
    this.started = true
  }

  private stop(): void {
    if (this.child && !this.child.killed) {
      this.child.kill('SIGTERM')
    }
    this.rpc?.close()
    this.rpc = null
    this.started = false
    this.child = null
  }

  /** 解析 bdy-core 二进制路径（dev / dist；win32 追加 .exe 候选）。 */
  private resolveBinary(): string {
    const fromEnv = process.env.BDY_CORE_BIN
    if (fromEnv && existsSync(fromEnv)) return fromEnv
    const exe = process.platform === 'win32' ? '.exe' : ''
    const candidates = [
      join(process.cwd(), 'native', 'bdy-core', 'dist', `bdy-core${exe}`),
      join(process.cwd(), '..', '..', 'native', 'bdy-core', 'dist', `bdy-core${exe}`),
      join(__dirname, '..', '..', '..', '..', '..', 'native', 'bdy-core', 'dist', `bdy-core${exe}`),
      join(process.cwd(), 'native', 'bdy-core', `bdy-core${exe}`),
    ]
    for (const c of candidates) {
      if (existsSync(c)) return c
    }
    return ''
  }

  /** 调用 bdy-core 方法。 */
  async call(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; requestId?: string },
  ): Promise<BdyRpcResult> {
    this.ensureStarted()
    if (!this.rpc) throw new Error('bdy-core not started')
    const requestId = opts?.requestId?.trim() || randomUUID()
    const resp = await this.rpc.call(method, params, {
      timeoutMs: opts?.timeoutMs,
      requestId,
    })
    return { ok: resp.ok, result: resp.result, error: resp.error }
  }
}

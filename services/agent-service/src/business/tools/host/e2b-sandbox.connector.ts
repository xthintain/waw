// E2bSandboxConnector：自托管 E2B sandbox 连接器。
// - 按需连接：不常驻长连接；每次执行前确保已连接（无 sandboxId → create；有 → connect 自动 resume 休眠）。
// - 读 env 配置：E2B_API_KEY / E2B_DOMAIN / E2B_API_URL / E2B_SANDBOX_URL / E2B_TEMPLATE。
// - SandboxFactory 可注入，便于单测 mock 掉真实 e2b import。
// SandboxLike 由 e2b-sandbox.tool 定义；为避免 tool→connector→tool 循环依赖，
// connector 改为本地定义最小抽象（与 tool 中结构兼容），不再反向 import tool。
export interface SandboxLike {
  sandboxId: string
  commands: {
    run(
      cmd: string,
      opts?: {
        cwd?: string
        timeoutMs?: number
        user?: string
        envs?: Record<string, string>
      },
    ): Promise<{
      stdout: string
      stderr: string
      exitCode?: number
    }>
  }
  files: {
    write(path: string, data: string): Promise<unknown>
    read(path: string): Promise<string>
  }
  kill(): Promise<unknown>
}
import { layerLogger } from '../../../shared/logger'

const log = layerLogger('e2b-sandbox-connector', 'tool', 'basic')

export interface E2bSandboxConfig {
  apiKey?: string
  domain?: string
  apiUrl?: string
  sandboxUrl?: string
  template?: string
  /** debug 模式：直连本地 envd（默认 E2B_DEBUG 或 false）。 */
  debug?: boolean
  /** 当前 sandbox id（连接后填充，供历史记录）。 */
  sandboxId?: string
}

/** 从 env 读默认配置（全部可覆盖/留空）。 */
export function loadE2bSandboxConfig(env: NodeJS.ProcessEnv = process.env): E2bSandboxConfig {
  return {
    apiKey: env.E2B_API_KEY?.trim() || undefined,
    domain: env.E2B_DOMAIN?.trim() || undefined,
    apiUrl: env.E2B_API_URL?.trim() || undefined,
    sandboxUrl: env.E2B_SANDBOX_URL?.trim() || undefined,
    template: env.E2B_TEMPLATE?.trim() || undefined,
    debug: (env.E2B_DEBUG || 'false').toLowerCase() === 'true',
  }
}

/** 自托管连接参数（传给 SDK 的 ConnectionOpts 子集）。 */
export interface E2bConnectionOpts {
  apiKey?: string
  domain?: string
  apiUrl?: string
  sandboxUrl?: string
  /** debug 模式直连本地 envd。 */
  debug?: boolean
}

/**
 * Sandbox 工厂：封装 e2b SDK 的 create/connect，抽象成可注入边界。
 * 生产用 `realE2bSandboxFactory`（import('e2b')）；单测注入 fake。
 */
export interface SandboxFactory {
  /** 创建新 sandbox（自托管）。 */
  create(opts: E2bConnectionOpts & { template?: string }): Promise<SandboxLike>
  /** 连接已存在 sandbox（自托管；若休眠自动 resume）。 */
  connect(sandboxId: string, opts: E2bConnectionOpts): Promise<SandboxLike>
}

/** 生产工厂：动态 import e2b，连接自托管。 */
export function realE2bSandboxFactory(): SandboxFactory {
  return {
    async create(opts) {
      const { Sandbox } = await import('e2b')
      const s = await Sandbox.create({
        ...toConnectionOpts(opts),
        template: opts.template,
      } as never)
      return toSandboxLike(s)
    },
    async connect(sandboxId, opts) {
      const { Sandbox } = await import('e2b')
      const s = await Sandbox.connect(sandboxId, toConnectionOpts(opts) as never)
      return toSandboxLike(s)
    },
  }
}

function toConnectionOpts(opts: E2bConnectionOpts & { template?: string }): E2bConnectionOpts {
  return {
    ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
    ...(opts.domain ? { domain: opts.domain } : {}),
    ...(opts.apiUrl ? { apiUrl: opts.apiUrl } : {}),
    ...(opts.sandboxUrl ? { sandboxUrl: opts.sandboxUrl } : {}),
    ...(opts.debug ? { debug: true } : {}),
  }
}

function toSandboxLike(s: {
  sandboxId?: string
  commands: {
    run(
      cmd: string,
      opts?: { cwd?: string; timeoutMs?: number; user?: string; envs?: Record<string, string> },
    ): Promise<{ stdout: string; stderr: string; exitCode?: number }>
  }
  files: {
    write(path: string, data: string): Promise<unknown>
    read(path: string): Promise<string>
  }
  kill(): Promise<unknown>
}): SandboxLike {
  return {
    sandboxId: s.sandboxId ?? 'e2b',
    commands: { run: (cmd, opts) => s.commands.run(cmd, opts) },
    files: { write: (p, d) => s.files.write(p, d), read: (p) => s.files.read(p) },
    kill: () => s.kill(),
  }
}

/**
 * 连接器：按需连接 + 会话级复用 + 休眠 resume。
 * - ensureSandbox()：首次 create；之后每次 connect(sandboxId)（自动 resume 休眠）。
 * - 子操作 run / writeFile / readFile / info / kill。
 */
export class E2bSandboxConnector {
  private sandboxId?: string
  private sandbox?: SandboxLike

  constructor(
    private readonly factory: SandboxFactory,
    private config: E2bSandboxConfig = loadE2bSandboxConfig(),
  ) {}

  private connectionOpts(): E2bConnectionOpts {
    return {
      apiKey: this.config.apiKey,
      domain: this.config.domain,
      apiUrl: this.config.apiUrl,
      sandboxUrl: this.config.sandboxUrl,
      debug: this.config.debug,
    }
  }

  /** 确保已连接：无 sandbox 则 create，有则 connect（自动 resume 休眠）。返回当前沙箱。 */
  async ensureSandbox(): Promise<SandboxLike> {
    if (this.sandbox && this.sandboxId) {
      return this.sandbox
    }
    if (!this.sandboxId) {
      const s = await this.factory.create({
        ...this.connectionOpts(),
        template: this.config.template,
      })
      this.sandbox = s
      this.sandboxId = s.sandboxId
      log.info({ event: 'e2b.connector.created', sandboxId: s.sandboxId })
      return s
    }
    // 有 sandboxId 但连接已失效/休眠：重新 connect（自动 resume）
    this.sandbox = await this.factory.connect(this.sandboxId, this.connectionOpts())
    log.info({ event: 'e2b.connector.reconnected', sandboxId: this.sandboxId })
    return this.sandbox
  }

  async run(
    command: string,
    opts?: { cwd?: string; timeoutMs?: number; user?: string; envs?: Record<string, string> },
  ): Promise<{ stdout: string; stderr: string; exitCode?: number }> {
    const s = await this.ensureSandbox()
    const t0 = Date.now()
    try {
      const r = await s.commands.run(command, opts)
      log.info(
        {
          event: 'e2b.connector.run.done',
          sandboxId: s.sandboxId,
          ms: Date.now() - t0,
          exitCode: r.exitCode,
        },
        'e2b sandbox run done',
      )
      return r
    } catch (err) {
      log.error(
        {
          event: 'e2b.connector.run.failed',
          sandboxId: s.sandboxId,
          ms: Date.now() - t0,
          err: err instanceof Error ? err.message : String(err),
        },
        'e2b sandbox run failed',
      )
      throw err
    }
  }

  async writeFile(path: string, data: string): Promise<void> {
    const s = await this.ensureSandbox()
    await s.files.write(path, data)
    log.debug({ event: 'e2b.connector.write_file', sandboxId: s.sandboxId, path })
  }

  async readFile(path: string): Promise<string> {
    const s = await this.ensureSandbox()
    const data = await s.files.read(path)
    log.debug({ event: 'e2b.connector.read_file', sandboxId: s.sandboxId, path })
    return data
  }

  /** 返回当前连接配置（含 sandboxId，供写入历史）。 */
  currentConfig(): E2bSandboxConfig {
    return { ...this.config, sandboxId: this.sandboxId }
  }

  /** 更新连接配置并重置当前连接：下次 ensure 用新地址。 */
  updateConfig(partial: Partial<E2bSandboxConfig>): void {
    this.config = { ...this.config, ...partial }
    log.info({ event: 'e2b.connector.update_config' })
    // 断开已建立的连接（若有），确保下次用新配置重新连接
    this.sandbox = undefined
    this.sandboxId = undefined
  }

  /** 返回当前连接配置（apiKey 脱敏）。 */
  getConfig(): E2bSandboxConfig {
    const cfg = { ...this.config }
    if (cfg.apiKey) {
      const k = cfg.apiKey
      cfg.apiKey = k.length > 4 ? `${'*'.repeat(Math.max(0, k.length - 4))}${k.slice(-4)}` : '****'
    }
    return cfg
  }

  async info(): Promise<{ sandboxId?: string }> {
    if (this.sandboxId) return { sandboxId: this.sandboxId }
    const s = await this.ensureSandbox()
    return { sandboxId: s.sandboxId }
  }

  async kill(): Promise<void> {
    const s = await this.ensureSandbox()
    await s.kill()
    log.info({ event: 'e2b.connector.killed', sandboxId: s.sandboxId })
    this.sandbox = undefined
    this.sandboxId = undefined
  }

  get currentSandboxId(): string | undefined {
    return this.sandboxId
  }
}

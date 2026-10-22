// 工作区设置：L1 内存 + PG（或 JSON 文件回退）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, normalize, resolve, sep } from 'node:path'
import { Injectable, Optional, type OnModuleInit } from '@nestjs/common'
import type {
  ShellPolicySettings,
  ShellProxySettings,
  UpdateWorkspaceSettingsRequest,
  WorkspaceSettings,
} from '@desktop/shared-types'
import { Prisma } from '@desktop/host/generated/prisma-agent-client'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import { rootLogger } from '@desktop/shared/logger'
import { DEFAULT_SHELL_BLACKLIST, evaluateShellPolicy } from './shell-policy'

const log = rootLogger.child({ module: 'workspace-settings' })
const GLOBAL_ID = 'global'

export type ShellEvalResult =
  | { ok: true; cwd: string }
  | {
      ok: false
      reason: string
      kind?: 'empty' | 'blacklist' | 'whitelist' | 'cwd'
      matchedRule?: string
    }

function defaultShell(): ShellPolicySettings {
  return {
    whitelist: [],
    blacklist: [...DEFAULT_SHELL_BLACKLIST],
    allowCustomCwd: false,
  }
}

function defaultShellProxy(): ShellProxySettings {
  return { url: undefined, noProxy: undefined }
}

function defaultRoot(): string {
  return process.env.WORKSPACE_ROOT?.trim() || process.cwd()
}

function normalizeRoot(raw: string): string {
  const abs = resolve(raw.trim() || defaultRoot())
  return normalize(abs)
}

function isPathInsideRoot(root: string, candidate: string): boolean {
  const r = normalize(resolve(root))
  const c = normalize(resolve(candidate))
  if (c === r) return true
  const prefix = r.endsWith(sep) ? r : r + sep
  return c.startsWith(prefix)
}

@Injectable()
export class WorkspaceSettingsService implements OnModuleInit {
  private cache: WorkspaceSettings | null = null
  private readonly filePath: string
  private readonly usePrisma: boolean

  constructor(@Optional() private readonly prisma?: PrismaService) {
    this.filePath = process.env.WORKSPACE_SETTINGS_PATH ?? 'data/workspace-settings.json'
    this.usePrisma = Boolean(prisma) && !process.env.WORKSPACE_SETTINGS_PATH
  }

  async onModuleInit(): Promise<void> {
    await this.get()
  }

  async get(): Promise<WorkspaceSettings> {
    if (this.cache) return structuredClone(this.cache)
    const loaded = this.usePrisma ? await this.loadPrisma() : this.loadFile()
    this.cache = loaded ?? this.buildDefault()
    if (!loaded) {
      await this.persist(this.cache)
    }
    return structuredClone(this.cache)
  }

  async update(body: UpdateWorkspaceSettingsRequest): Promise<WorkspaceSettings> {
    const cur = await this.get()
    const nextShell: ShellPolicySettings = {
      whitelist: body.shell?.whitelist ?? cur.shell.whitelist,
      blacklist: body.shell?.blacklist ?? cur.shell.blacklist,
      allowCustomCwd: body.shell?.allowCustomCwd ?? cur.shell.allowCustomCwd,
    }
    if (!Array.isArray(nextShell.whitelist) || !Array.isArray(nextShell.blacklist)) {
      throw new Error('shell.whitelist / shell.blacklist must be string arrays')
    }
    nextShell.whitelist = nextShell.whitelist.map((s) => String(s).trim()).filter(Boolean)
    nextShell.blacklist = nextShell.blacklist.map((s) => String(s).trim()).filter(Boolean)

    const rootRaw = body.workspaceRoot !== undefined ? body.workspaceRoot : cur.workspaceRoot
    if (!String(rootRaw ?? '').trim()) {
      throw new Error('workspaceRoot is required')
    }
    const workspaceRoot = normalizeRoot(String(rootRaw))

    const nextProxy: ShellProxySettings = {
      url:
        body.shellProxy?.url !== undefined
          ? (body.shellProxy.url ?? '').trim()
          : cur.shellProxy?.url,
      noProxy:
        body.shellProxy?.noProxy !== undefined
          ? (body.shellProxy.noProxy ?? '').trim()
          : cur.shellProxy?.noProxy,
    }

    const next: WorkspaceSettings = {
      workspaceRoot,
      shell: nextShell,
      shellProxy: nextProxy,
      updatedAt: new Date().toISOString(),
    }
    await this.persist(next)
    this.cache = next
    log.info(
      { workspaceRoot, allowCustomCwd: nextShell.allowCustomCwd },
      'workspace settings updated',
    )
    return structuredClone(next)
  }

  async resolveWorkspaceRoot(): Promise<string> {
    const s = await this.get()
    return s.workspaceRoot
  }

  /** 同步读取：优先内存缓存，否则 env/cwd（避免 GitInfo 构造期异步） */
  peekWorkspaceRoot(): string {
    if (this.cache?.workspaceRoot) return this.cache.workspaceRoot
    return normalizeRoot(defaultRoot())
  }

  /**
   * 校验命令策略 + 解析 cwd。
   * allowCustomCwd=false → 强制 workspaceRoot；
   * true → 解析相对/绝对路径，必须落在根内。
   * bypassBlacklist → 用户 HITL 批准后跳过黑名单（白名单与 cwd 仍生效）。
   */
  async evaluateShellCommand(
    command: string,
    cwd?: string,
    opts?: {
      bypassBlacklist?: boolean
      workspaceRootOverride?: string
      /** 多工作区：cwd 须落在任一 root；默认 cwd 仍为 workspaceRootOverride/primary */
      writableRoots?: string[]
    },
  ): Promise<ShellEvalResult> {
    const settings = await this.get()
    const policy = evaluateShellPolicy(command, settings.shell, {
      bypassBlacklist: opts?.bypassBlacklist,
    })
    if (!policy.ok) {
      return {
        ok: false,
        reason: policy.reason,
        kind: policy.kind,
        matchedRule: policy.matchedRule,
      }
    }

    const primary = opts?.workspaceRootOverride
      ? normalizeRoot(opts.workspaceRootOverride)
      : settings.workspaceRoot
    const roots =
      opts?.writableRoots && opts.writableRoots.length > 0
        ? opts.writableRoots.map(normalizeRoot)
        : [primary]

    if (!settings.shell.allowCustomCwd || !cwd?.trim()) {
      return { ok: true, cwd: primary }
    }

    const raw = cwd.trim()
    const resolved = isAbsolute(raw) ? normalize(resolve(raw)) : normalize(resolve(primary, raw))
    const inside = roots.some((root) => isPathInsideRoot(root, resolved))
    if (!inside) {
      return {
        ok: false,
        kind: 'cwd',
        reason: `cwd outside writable roots: ${resolved} (roots=${roots.join(',')})`,
      }
    }
    return { ok: true, cwd: resolved }
  }

  private buildDefault(): WorkspaceSettings {
    return {
      workspaceRoot: normalizeRoot(defaultRoot()),
      shell: defaultShell(),
      shellProxy: defaultShellProxy(),
      updatedAt: new Date().toISOString(),
    }
  }

  private async persist(settings: WorkspaceSettings): Promise<void> {
    if (this.usePrisma && this.prisma) {
      await this.prisma.wawWorkspaceSettings.upsert({
        where: { id: GLOBAL_ID },
        create: {
          id: GLOBAL_ID,
          workspaceRoot: settings.workspaceRoot,
          shellPolicy: settings.shell as unknown as Prisma.InputJsonValue,
          shellProxy: settings.shellProxy as unknown as Prisma.InputJsonValue,
        },
        update: {
          workspaceRoot: settings.workspaceRoot,
          shellPolicy: settings.shell as unknown as Prisma.InputJsonValue,
          shellProxy: settings.shellProxy as unknown as Prisma.InputJsonValue,
        },
      })
      return
    }
    mkdirSync(dirname(this.filePath), { recursive: true })
    writeFileSync(this.filePath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  }

  private async loadPrisma(): Promise<WorkspaceSettings | null> {
    if (!this.prisma) return null
    try {
      const row = await this.prisma.wawWorkspaceSettings.findUnique({ where: { id: GLOBAL_ID } })
      if (!row) return null
      return this.fromStored(
        row.workspaceRoot,
        row.shellPolicy,
        row.updatedAt.toISOString(),
        row.shellProxy,
      )
    } catch (err) {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, 'prisma load failed')
      return null
    }
  }

  private loadFile(): WorkspaceSettings | null {
    if (!existsSync(this.filePath)) return null
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<WorkspaceSettings>
      if (!raw.workspaceRoot) return null
      return this.fromStored(raw.workspaceRoot, raw.shell, raw.updatedAt, raw.shellProxy)
    } catch {
      return null
    }
  }

  private fromStored(
    workspaceRoot: string,
    shellRaw: unknown,
    updatedAt?: string,
    shellProxyRaw?: unknown,
  ): WorkspaceSettings {
    const shellIn = (shellRaw ?? {}) as Partial<ShellPolicySettings>
    const shell: ShellPolicySettings = {
      whitelist: Array.isArray(shellIn.whitelist)
        ? shellIn.whitelist.map(String)
        : defaultShell().whitelist,
      blacklist: Array.isArray(shellIn.blacklist)
        ? shellIn.blacklist.map(String)
        : defaultShell().blacklist,
      allowCustomCwd:
        typeof shellIn.allowCustomCwd === 'boolean'
          ? shellIn.allowCustomCwd
          : defaultShell().allowCustomCwd,
    }
    const proxyIn = (shellProxyRaw ?? {}) as Partial<ShellProxySettings>
    const proxy: ShellProxySettings = {
      url: typeof proxyIn.url === 'string' ? proxyIn.url.trim() : undefined,
      noProxy: typeof proxyIn.noProxy === 'string' ? proxyIn.noProxy.trim() : undefined,
    }
    return {
      workspaceRoot: normalizeRoot(workspaceRoot),
      shell,
      shellProxy: proxy,
      updatedAt: updatedAt ?? new Date().toISOString(),
    }
  }
}

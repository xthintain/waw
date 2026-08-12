// 项目本地 npm 安装：把 MCP 包落到 data/plugins/<id>，可按元数据恢复，避免依赖全局 npx 缓存。
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { McpHubConfig } from '@waw/shared-types'
import { runShell, shellQuote } from '../../shared/run-shell'
import { rootLogger } from '../../shared/logger'

const log = rootLogger.child({ module: 'plugin-local-install' })

const DEFAULT_INSTALL_ROOT = 'data/plugins'
const NPM_INSTALL_TIMEOUT_MS = 120_000
const NPM_INSTALL_MAX_OUTPUT = 256_000

export interface LocalInstallResult {
  installPath: string
  resolvedVersion?: string
  command: string
  args: string[]
}

export function getPluginInstallRoot(): string {
  return process.env.PLUGIN_INSTALL_ROOT ?? DEFAULT_INSTALL_ROOT
}

export function installPathFor(entryId: string, root = getPluginInstallRoot()): string {
  return join(root, entryId)
}

export function packageDir(installPath: string, packageName: string): string {
  return join(installPath, 'node_modules', ...packageName.split('/'))
}

export function isLocalPackagePresent(installPath: string, packageName: string): boolean {
  return existsSync(join(packageDir(installPath, packageName), 'package.json'))
}

/** 从已安装包解析 node 启动命令 */
export function resolveLocalLaunch(
  installPath: string,
  packageName: string,
): { command: string; args: string[]; resolvedVersion?: string } {
  const dir = packageDir(installPath, packageName)
  const pkgJsonPath = join(dir, 'package.json')
  if (!existsSync(pkgJsonPath)) {
    throw new Error(`local package missing: ${packageName} under ${installPath}`)
  }
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
    version?: string
    bin?: string | Record<string, string>
    main?: string
  }
  const resolvedVersion = pkg.version
  let binRel: string | undefined
  if (typeof pkg.bin === 'string') {
    binRel = pkg.bin
  } else if (pkg.bin && typeof pkg.bin === 'object') {
    const keys = Object.keys(pkg.bin)
    binRel = keys.length ? pkg.bin[keys[0]!] : undefined
  }
  if (binRel) {
    return {
      command: process.execPath,
      args: [join(dir, binRel)],
      resolvedVersion,
    }
  }
  const main = pkg.main ?? 'index.js'
  return {
    command: process.execPath,
    args: [join(dir, main)],
    resolvedVersion,
  }
}

/** npm install --prefix <root>/<id> <spec> */
export async function installNpmPackage(opts: {
  entryId: string
  packageName: string
  version?: string
  root?: string
}): Promise<LocalInstallResult> {
  const root = opts.root ?? getPluginInstallRoot()
  const installPath = installPathFor(opts.entryId, root)
  mkdirSync(installPath, { recursive: true })
  const spec = opts.version ? `${opts.packageName}@${opts.version}` : opts.packageName
  const cmd = `npm install --prefix ${shellQuote(installPath)} ${shellQuote(spec)}`
  log.info({ entryId: opts.entryId, spec, installPath }, 'npm local install')
  const result = await runShell({
    command: cmd,
    timeoutMs: Number(process.env.PLUGIN_NPM_INSTALL_TIMEOUT_MS ?? NPM_INSTALL_TIMEOUT_MS),
    maxOutputBytes: NPM_INSTALL_MAX_OUTPUT,
  })
  if (result.timedOut || (result.exitCode !== 0 && result.exitCode !== null)) {
    const detail = (result.stderr || result.stdout || 'npm install failed').slice(0, 2000)
    throw new Error(`npm install failed (${result.exitCode ?? 'timeout'}): ${detail}`)
  }
  if (!isLocalPackagePresent(installPath, opts.packageName)) {
    throw new Error(`npm install finished but package not found: ${opts.packageName}`)
  }
  const launch = resolveLocalLaunch(installPath, opts.packageName)
  return {
    installPath,
    resolvedVersion: launch.resolvedVersion,
    command: launch.command,
    args: launch.args,
  }
}

export async function removeLocalInstall(installPath: string | undefined): Promise<void> {
  if (!installPath) return
  if (!existsSync(installPath)) return
  rmSync(installPath, { recursive: true, force: true })
  log.info({ installPath }, 'removed local plugin install')
}

/**
 * 确保 npm 来源 MCP 已落本地；缺失则按元数据重装。
 * 返回可能更新后的 config（含 command / installPath / resolvedVersion）。
 */
export async function ensureLocalInstallConfig(
  entryId: string,
  cfg: McpHubConfig,
): Promise<McpHubConfig> {
  if (cfg.installSource !== 'npm' || !cfg.packageRef?.trim()) {
    return cfg
  }
  const packageName = cfg.packageRef.trim()
  const installPath = cfg.installPath?.trim() || installPathFor(entryId)

  if (!isLocalPackagePresent(installPath, packageName)) {
    const installed = await installNpmPackage({
      entryId,
      packageName,
      version: cfg.version ?? cfg.resolvedVersion,
      root: getPluginInstallRoot(),
    })
    return {
      ...cfg,
      installSource: 'npm',
      packageRef: packageName,
      installPath: installed.installPath,
      resolvedVersion: installed.resolvedVersion ?? cfg.resolvedVersion,
      command: installed.command,
      args: installed.args,
    }
  }

  const launch = resolveLocalLaunch(installPath, packageName)
  return {
    ...cfg,
    installSource: 'npm',
    packageRef: packageName,
    installPath,
    resolvedVersion: launch.resolvedVersion ?? cfg.resolvedVersion,
    command: launch.command,
    args: launch.args,
  }
}

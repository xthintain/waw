// 项目本地 npm 安装：把 MCP 包落到 data/plugins/<id>，可按元数据恢复，避免依赖全局 npx 缓存。
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import type { McpHubConfig } from '@desktop/shared-types'
import { runShell, shellQuote } from '@desktop/shared/run-shell'
import { rootLogger } from '@desktop/shared/logger'

const log = rootLogger.child({ module: 'plugin-local-install' })

const isWin = process.platform === 'win32'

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

/**
 * 解析可用的 npm 可执行文件。
 * systemd / 非登录 shell 的 PATH 往往没有 nvm，直接跑 `npm` 会报 command not found。
 */
export function resolveNpmBin(): string {
  const fromEnv = process.env.NPM_BIN?.trim()
  if (fromEnv && existsSync(fromEnv)) return fromEnv

  if (isWin) {
    // Windows（nvm4w/标准 Node）：npm 是 bash shim（npm）/ cmd / ps1 三件套，
    // 统一由 node 直跑 npm-cli.js（与 node.exe 同根的 node_modules/npm/bin/），避开 cmd/bash 依赖
    const cli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (existsSync(cli)) return cli
    return 'npm.cmd'
  }

  const sibling = join(dirname(process.execPath), 'npm')
  if (existsSync(sibling)) return sibling

  const nvmRoot = process.env.NVM_DIR?.trim() || join(homedir(), '.nvm')
  const versionsDir = join(nvmRoot, 'versions', 'node')
  if (existsSync(versionsDir)) {
    let versions: string[] = []
    try {
      versions = readdirSync(versionsDir)
    } catch {
      versions = []
    }
    versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const v of versions) {
      const candidate = join(versionsDir, v, 'bin', 'npm')
      if (existsSync(candidate)) return candidate
    }
  }

  for (const p of ['/usr/local/bin/npm', '/usr/bin/npm']) {
    if (existsSync(p)) return p
  }
  return 'npm'
}

/** 用「与 npm 同目录的 node」跑 npm-cli.js，避免 shebang 再找 PATH 里的 node。 */
export function resolveNpmInstallCommand(
  installPath: string,
  spec: string,
): {
  command: string
  pathPrefix: string
} {
  const npmBin = resolveNpmBin()
  const npmDir = dirname(npmBin)
  const nodeBeside = join(npmDir, 'node')
  const nodeBin = existsSync(nodeBeside) ? nodeBeside : process.execPath

  let npmCli = npmBin
  try {
    const real = realpathSync(npmBin)
    if (real.endsWith('npm-cli.js')) npmCli = real
  } catch {
    // keep npmBin
  }
  // win32：NPM_BIN 指向 npm/npm.cmd/npm.ps1 时，回落到同根 npm-cli.js（node 直跑，不依赖 cmd/bash）
  if (isWin && npmCli === npmBin && !npmCli.toLowerCase().endsWith('.js')) {
    const cli = join(dirname(npmBin), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (existsSync(cli)) npmCli = cli
  }

  const command = `${shellQuote(nodeBin)} ${shellQuote(npmCli)} install --prefix ${shellQuote(installPath)} ${shellQuote(spec)}`
  return { command, pathPrefix: npmDir }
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
  const { command: cmd, pathPrefix } = resolveNpmInstallCommand(installPath, spec)
  log.info(
    { entryId: opts.entryId, spec, installPath, npm: resolveNpmBin(), pathPrefix },
    'npm local install',
  )
  const result = await runShell({
    command: cmd,
    timeoutMs: Number(process.env.PLUGIN_NPM_INSTALL_TIMEOUT_MS ?? NPM_INSTALL_TIMEOUT_MS),
    maxOutputBytes: NPM_INSTALL_MAX_OUTPUT,
    env: {
      // PATH 分隔符平台化（Windows 为 ;）；win32 不做 POSIX 目录兜底
      PATH: isWin
        ? pathPrefix
          ? `${pathPrefix};${process.env.PATH ?? ''}`
          : (process.env.PATH ?? '')
        : `${pathPrefix}:${process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'}`,
    },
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
  // 只删插件安装根内的目录：手动配置的 skill 可能把 path 指向用户自己的仓库。
  const root = resolve(getPluginInstallRoot())
  const target = resolve(installPath)
  if (target === root || !target.startsWith(`${root}${sep}`)) {
    log.warn({ installPath, root, event: 'plugin_install.remove_skipped' }, 'outside install root')
    return
  }
  if (!existsSync(target)) return
  rmSync(target, { recursive: true, force: true })
  log.info({ installPath: target }, 'removed local plugin install')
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

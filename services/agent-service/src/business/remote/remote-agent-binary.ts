// remote agent 二进制定位：本机 spawn 用本机产物；scp 上传固定用 Linux 交叉产物。
// win32 的本机产物是 .exe，绝不能上传给 Linux 远端（否则远端 Exec format error）。
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const DIST_SUFFIX = join('native', 'waw-remote-agent', 'dist', 'waw-remote-agent')

/**
 * 仓库根锚定：agent-service 的 cwd 在不同启动方式下并不相同（systemd 的
 * WorkingDirectory、dev-runtime 的 serviceDir、`pnpm --filter dev` 都在
 * `services/agent-service`，手动运行也可能是仓库根），不能假定 cwd 就是仓库根。
 * 按 `pnpm-workspace.yaml` + `native/` 锚定，和 bdy-config 的 repoRootFromCwd 同思路。
 */
function findRepoRoot(cwd: string): string | null {
  const candidates = [
    cwd,
    resolve(cwd, '..'),
    resolve(cwd, '..', '..'),
    resolve(cwd, '..', '..', '..'),
  ]
  for (const root of candidates) {
    if (existsSync(join(root, 'pnpm-workspace.yaml')) && existsSync(join(root, 'native'))) {
      return root
    }
  }
  return null
}

/**
 * 默认候选路径（可注入 cwd / 模块目录以便单测）。`moduleDir` 为
 * `(src|dist)/business/remote`，到仓库根需上跳 5 层；`cwd` 可能是仓库根，
 * 也可能是 `services/agent-service`（上跳 2 层）。
 */
export function defaultRemoteAgentBases(
  cwd: string = process.cwd(),
  moduleDir: string = __dirname,
): string[] {
  const bases: string[] = []
  const root = findRepoRoot(cwd)
  if (root) bases.push(resolve(root, DIST_SUFFIX))
  bases.push(
    resolve(moduleDir, '../../../../..', DIST_SUFFIX),
    resolve(cwd, '..', '..', DIST_SUFFIX),
    resolve(cwd, DIST_SUFFIX),
  )
  return [...new Set(bases)]
}

function firstExisting(candidates: string[]): string {
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return candidates[0]!
}

/** 本机 spawn（stdio / WS）用：win32 优先同名 `.exe`，再回退无后缀。 */
export function resolveLocalRemoteAgentBin(bases: string[] = defaultRemoteAgentBases()): string {
  const env = process.env.WAW_REMOTE_AGENT_BIN?.trim()
  if (env) return resolve(env)
  const candidates =
    process.platform === 'win32' ? [...bases.map((b) => `${b}.exe`), ...bases] : bases
  return firstExisting(candidates)
}

/**
 * scp 上传到 Linux 远端用：只认 Linux 交叉产物（无后缀），绝不选用 `.exe`。
 * 覆盖顺序：`WAW_REMOTE_AGENT_LINUX_BIN` → `WAW_REMOTE_AGENT_BIN`。
 * 后者是文档里的老覆盖方式（同一平台产物），非 win32 直接沿用；win32 上它可能指向本机
 * .exe，只有目标不是 .exe（用户显式指向 GOOS=linux 交叉产物）时才采用。
 */
export function resolveUploadRemoteAgentBin(bases: string[] = defaultRemoteAgentBases()): string {
  const linux = process.env.WAW_REMOTE_AGENT_LINUX_BIN?.trim()
  if (linux) return resolve(linux)
  const shared = process.env.WAW_REMOTE_AGENT_BIN?.trim()
  if (shared) {
    const isExe = shared.toLowerCase().endsWith('.exe')
    if (process.platform !== 'win32' || !isExe) return resolve(shared)
  }
  return firstExisting(bases)
}

export function localRemoteAgentMissingMessage(bin: string): string {
  return process.platform === 'win32'
    ? `waw-remote-agent binary missing: ${bin} (run native/waw-remote-agent/build.ps1, or pnpm build:remote-agent:win)`
    : `waw-remote-agent binary missing: ${bin} (run native/waw-remote-agent/build.sh)`
}

export function uploadRemoteAgentMissingMessage(bin: string): string {
  const how =
    process.platform === 'win32'
      ? '$env:GOOS="linux"; native/waw-remote-agent/build.ps1 (or pnpm build:remote-agent:win with GOOS=linux)'
      : 'GOOS=linux native/waw-remote-agent/build.sh'
  return `Linux waw-remote-agent binary missing: ${bin} (build it for the SSH remote with ${how}; override with WAW_REMOTE_AGENT_LINUX_BIN)`
}

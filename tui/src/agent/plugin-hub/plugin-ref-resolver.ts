// plugin-ref-resolver（TUI 剪裁版）：仅本地 ref 解析——目录路径 / 已安装 id。
// 复制自 agent-service@8cce5c34 business/plugin-hub/plugin-ref-resolver.ts（fork）。
// 剪除面：
//   1) npm 解析：parseNpmPackageRef / resolveNpmRef / buildPendingNpmMcpConfig / slugify /
//      GitHub 拒绝提示 —— TUI v1 无 npm 市场/安装（剪裁铁律）。
//   2) 结果类型：不再返回 shared-types 的 ResolvePluginRefResult（其形态为 source:'npm'；
//      本文件改为 TUI 本地类型 ResolveLocalRefResult，含 local/missing 两种判别）。
// 保留：LOCAL_INSTALL_PENDING_COMMAND、mergeMcpEnv 原样；resolvePluginRef 仅剩本地目录分支
//       （ref 形如 ./dir、../dir、C:\dir、/dir，或落盘的已安装 id —— 后者的"已安装"判定由
//       PluginHubService 先用 store.findById 处理，本地解析器只负责路径判别）。
import { existsSync, statSync } from 'node:fs'
import { basename, isAbsolute, resolve } from 'node:path'
import type { McpHubConfig } from '@waw/shared-types'

/** 本地安装前的占位 command；assertConfig / UI 可识别 */
export const LOCAL_INSTALL_PENDING_COMMAND = '(local-install)'

export type ResolveLocalRefResult =
  { kind: 'local'; source: string; name: string } | { kind: 'missing'; source: string }

const PATH_LIKE_RE = /^(\.{1,2}[\\/]|[a-zA-Z]:[\\/]|\/)/

/**
 * 解析本地插件 ref：路径形态（./dir、../dir、绝对路径、或磁盘上确实存在的目录）→ local；
 * 其余（npm 包名形态 / 未知 id）→ missing。不访问网络。
 */
export function resolveLocalRef(ref: string): ResolveLocalRefResult {
  const trimmed = ref.trim()
  if (!trimmed) {
    throw new Error('ref is required')
  }
  const pathLike = PATH_LIKE_RE.test(trimmed) || isAbsolute(trimmed) || existsSync(trimmed)
  if (!pathLike) {
    return { kind: 'missing', source: trimmed }
  }
  if (!existsSync(trimmed)) {
    return { kind: 'missing', source: trimmed }
  }
  if (!statSync(trimmed).isDirectory()) {
    return { kind: 'missing', source: trimmed }
  }
  return { kind: 'local', source: resolve(trimmed), name: basename(trimmed) }
}

export function mergeMcpEnv(base: McpHubConfig, env?: Record<string, string>): McpHubConfig {
  if (!env || Object.keys(env).length === 0) return base
  return { ...base, env: { ...(base.env ?? {}), ...env } }
}

/**
 * 工作区落点代码摘要：把执行树 feature 子树在 `## 架构` 里声明的落点文件
 * 哈希成稳定指纹，供增量验证与 `close` 门禁发现「树外改了代码」。
 *
 * 纯哈希/路径规则与磁盘读取分开：`featureLandingPaths`、`featureDigestOf`、
 * `treeCodeDigestOf` 不碰文件系统，测试可直接用；只有 `collect*` 才读盘。
 * 文件不存在记 `missing`，大于 2MB 的文件降级为 size+mtime，避免一次 verify
 * 把大文件读进内存。子树没有任何落点路径时返回 `undefined`——不扫描整仓，也
 * 不误伤没有 `## 架构` 段的小节点。
 */
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import type { DesignNode, DesignTree } from '@waw/shared-types'
import { archLandingPointsRaw } from './tag-rules.js'
import { subtreeOf } from './tree-graph.js'

export const CODE_DIGEST_MAX_FILE_BYTES = 2 * 1024 * 1024

/** SHA-256 truncated to 16 hex characters. */
export function hashHex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 16)
}

/** A relative workspace path with no drive, leading slash, or `..` escape. */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.includes('\0')) return false
  const normalized = path.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false
  return normalized
    .split('/')
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/** Declared landing paths of one feature subtree, de-duplicated and sorted. */
export function featureLandingPaths(tree: DesignTree, featureId: string): string[] {
  const paths = new Set<string>()
  for (const node of subtreeOf(tree, featureId)) {
    for (const raw of archLandingPointsRaw(node.tag)) {
      const path = raw.replace(/\\/g, '/').replace(/^\.\//, '')
      if (isSafeRelativePath(path)) paths.add(path)
    }
  }
  return [...paths].sort()
}

/** Per-feature digest from already-collected `{ path, fingerprint }` rows. */
export function featureDigestOf(
  entries: ReadonlyArray<{ path: string; fingerprint: string }>,
): string | undefined {
  if (entries.length === 0) return undefined
  const lines = entries
    .slice()
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((entry) => `${entry.path}=${entry.fingerprint}`)
  return hashHex(lines.join('\n'))
}

/** Tree-level digest from per-feature digests, keyed and sorted by feature id. */
export function treeCodeDigestOf(
  perFeature: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const lines = Object.entries(perFeature)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] > '')
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([featureId, digest]) => `${featureId}=${digest}`)
  return lines.length > 0 ? hashHex(lines.join('\n')) : undefined
}

/**
 * Resolve `relPath` under `rootDir` and confirm the real path (symlinks
 * followed) stays inside the real root. `null` for missing or escaping targets.
 */
function realPathWithinRoot(rootDir: string, relPath: string): string | null {
  if (!isSafeRelativePath(relPath)) return null
  try {
    const root = realpathSync(resolve(rootDir))
    const target = realpathSync(resolve(rootDir, relPath))
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`
    if (target !== root && !target.startsWith(prefix)) return null
    return target
  } catch {
    return null
  }
}

/** Safe existence check: relative path inside the real workspace root. */
export function pathExistsInRoot(rootDir: string, relPath: string): boolean {
  return realPathWithinRoot(rootDir, relPath) !== null
}

async function fingerprintFile(workspaceRoot: string, relPath: string): Promise<string> {
  const target = realPathWithinRoot(workspaceRoot, relPath)
  if (!target) return 'missing'
  try {
    const info = await stat(target)
    if (info.isFile() && info.size <= CODE_DIGEST_MAX_FILE_BYTES) {
      return hashHex(await readFile(target))
    }
    return `stat:${info.size}:${Math.trunc(info.mtimeMs)}`
  } catch {
    return 'missing'
  }
}

/** Digest one feature subtree's declared landing points (undefined when none). */
export async function collectFeatureCodeDigest(
  workspaceRoot: string,
  tree: DesignTree,
  featureId: string,
): Promise<string | undefined> {
  const paths = featureLandingPaths(tree, featureId)
  if (paths.length === 0) return undefined
  const entries: Array<{ path: string; fingerprint: string }> = []
  for (const path of paths) {
    entries.push({ path, fingerprint: await fingerprintFile(workspaceRoot, path) })
  }
  return featureDigestOf(entries)
}

export interface CollectedCodeDigests {
  /** Only features whose subtree declares at least one landing path. */
  perFeature: Record<string, string>
  treeDigest?: string
}

/** Collect code digests for every feature in the tree. */
export async function collectCodeDigests(
  workspaceRoot: string,
  tree: DesignTree,
): Promise<CollectedCodeDigests> {
  const features = tree.nodes.filter((node: DesignNode) => node.kind === 'feature')
  const perFeature: Record<string, string> = {}
  for (const feature of features) {
    const digest = await collectFeatureCodeDigest(workspaceRoot, tree, feature.id)
    if (digest !== undefined) perFeature[feature.id] = digest
  }
  const treeDigest = treeCodeDigestOf(perFeature)
  return treeDigest === undefined ? { perFeature } : { perFeature, treeDigest }
}

// Project location → absolute directory for timeline operations.
//
// The desktop stores what the user typed (`my-app`, `~/projects/my-app`, or an
// absolute path). Relative names live under ~/projects, exactly like the
// workspace binding, so a timeline never points anywhere else.
//
// A timeline REWRITES the directory it names (restoring a node deletes files
// the snapshot did not have), so the resolver also refuses the handful of
// roots where that would destroy something: the product source tree, an
// ancestor of it, and the home directory itself. The empty location is the
// default project, whose sessions run in the host's cwd (`<repo>/tui`).
import { existsSync } from 'node:fs'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { parseRemoteLocation } from '../../agent/session-workspace.js'
import { projectsBase, resolveLocalLocation } from '../workspace-path.js'

export type TreeRootResult = { root: string } | { error: string }

/**
 * The checkout this host was built from, found by walking up from the cwd.
 *
 * The Tauri shell starts the host in `<repo>/tui`; `pnpm --filter @waw/tui
 * host` starts it at the repo root. Two markers, so a nested project that
 * happens to contain one of them is not mistaken for the repository.
 */
export function findRepoRoot(start: string = process.cwd()): string | null {
  let dir = resolve(start)
  for (;;) {
    if (
      existsSync(join(dir, 'pnpm-workspace.yaml')) &&
      existsSync(join(dir, 'native', 'bdy-core'))
    ) {
      return dir
    }
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

export async function resolveTreeRoot(location: string): Promise<TreeRootResult> {
  const raw = location.trim()
  if (!raw) return { error: '默认项目没有独立目录，先为它选择或创建项目目录' }
  if (parseRemoteLocation(raw)) {
    return { error: '时间线只支持本机项目，远端项目暂不支持' }
  }
  const local = resolveLocalLocation(raw)
  if (!local) {
    return {
      error: '项目路径须为绝对路径，或相对 ~/projects 的路径（如 my-app）',
    }
  }
  if (local.create) await mkdir(local.root, { recursive: true })
  const info = await stat(local.root).catch(() => null)
  if (!info?.isDirectory()) return { error: `目录不可用：${local.root}` }

  // Canonicalise: `.bdynd` must live in ONE place for a project, so a symlink
  // alias has to resolve to the same key the store and the locks use.
  const root = await realpath(local.root).catch(() => null)
  if (!root) return { error: `目录不可用：${local.root}` }

  // The filesystem root is an ancestor of everything, so a snapshot there
  // would try to capture the whole disk; the projects container would mix
  // every project into one timeline. Both are refused before any git work.
  if (dirname(root) === root) {
    return { error: '不能用文件系统根目录做项目时间线，请选一个具体的项目目录' }
  }
  const home = await realpath(homedir()).catch(() => homedir())
  if (root === home) {
    return { error: '不能用主目录做项目时间线，请选一个具体的项目目录' }
  }
  const projects = await realpath(projectsBase(home)).catch(() => projectsBase(home))
  if (root === projects) {
    return { error: '不能用 ~/projects 本身做项目时间线，请选它下面的具体项目' }
  }
  const repo = findRepoRoot()
  if (repo) {
    const repoRoot = await realpath(repo).catch(() => repo)
    if (root === repoRoot || root.startsWith(repoRoot + sep)) {
      return { error: '不能对 web-agent 仓库本身做项目时间线（回溯会删改源码）' }
    }
    if (repoRoot.startsWith(root + sep)) {
      return { error: '项目目录包含 web-agent 仓库，回溯会波及源码' }
    }
  }
  return { root }
}

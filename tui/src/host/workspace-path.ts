/**
 * Where a conversation's tools run.
 *
 * A project's `location` is one of three things:
 *   - `ssh://alias/abs/path` — a remote host (see `parseRemoteLocation`);
 *   - a local absolute path — 打开目录 points at a directory the user owns, so
 *     it must already exist;
 *   - a path relative to `<home>/projects` — what 创建项目 writes, because a
 *     person names a project rather than a filesystem path, and the folder is
 *     made for them on first use.
 *
 * `~` is expanded here rather than stored expanded: a project file that says
 * `~/projects/app` keeps working if the home directory moves.
 */
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'

export const PROJECTS_DIR_NAME = 'projects'

export function projectsBase(home: string = homedir()): string {
  return join(home, PROJECTS_DIR_NAME)
}

export type LocalLocation = {
  root: string
  /** Relative and `~` locations are created on demand; absolute ones are not. */
  create: boolean
}

/**
 * Resolve a local project location, or `null` when it escapes its base
 * (`../elsewhere` is a path, not a project name).
 */
export function resolveLocalLocation(
  location: string,
  home: string = homedir(),
): LocalLocation | null {
  const raw = location.trim()
  if (!raw) return null
  if (raw === '~') return { root: home, create: false }
  if (raw.startsWith('~/')) return { root: resolve(home, raw.slice(2)), create: true }
  if (isAbsolute(raw)) return { root: resolve(raw), create: false }

  const base = projectsBase(home)
  const root = resolve(base, raw)
  if (root !== base && !root.startsWith(base + sep)) return null
  return { root, create: true }
}

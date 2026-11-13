/**
 * The three kinds of project the desktop knows.
 *
 * `tree` is a local working tree that also carries an engineering timeline
 * (`.bdynd/`, git history import, post-commit hook, netdisk snapshot sync).
 * It is NOT a remote project: its sessions run on this machine and bind as
 * `local`. The value is persisted as free-form TEXT; every read normalises
 * through `parseProjectKind` so a row written by a newer build cannot silently
 * turn into a plain local project here.
 */
export type ProjectKind = 'local' | 'remote' | 'tree'

export function parseProjectKind(value: unknown): ProjectKind {
  if (value === 'remote') return 'remote'
  if (value === 'tree') return 'tree'
  return 'local'
}

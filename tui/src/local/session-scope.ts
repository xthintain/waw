/**
 * Which directory a saved session belongs to.
 *
 * WHY THIS EXISTS. Sessions live in one flat directory (`<configDir>/sessions/`)
 * keyed by a UUID, so the ONLY thing that says where a conversation happened is
 * the `workspaceRoot` in its header. Without a comparison rule the `/resume`
 * list is the whole machine's history, which is what made one project's work
 * show up while standing in another.
 *
 * THE HARD PART IS EQUALITY, not the filter. The header is written from
 * `boundRootFor()`, i.e. `WAW_WS_ROOT` verbatim when it is set, otherwise
 * `process.cwd()`. That means the same directory can be recorded as
 * `/a/b`, `/a/b/`, `/a/./b`, `~/b`, or through a symlink, and a plain `===`
 * splits one project into several — losing sessions — while doing nothing about
 * two spellings that really are the same place. So both sides are canonicalized
 * the same way before they are compared, and the canonicalizer is the only
 * place that decision lives.
 *
 * WHAT IT DOES NOT DECIDE. An empty root (`''`) is not "the current directory":
 * it is "this file does not say" — legacies, hand-written files, and the stub
 * rows the HTTP host writes. Those are reported as `unknown` and shown as their
 * own group rather than being silently attributed to wherever the user happens
 * to stand.
 */
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, sep } from 'node:path'

/** Where a stored root sits relative to the directory waw was started in. */
export type SessionScope = 'current' | 'other' | 'unknown'

/** Expand a leading `~`, then hand the rest to the platform resolver. */
function expandHome(raw: string): string {
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return resolve(homedir(), raw.slice(2))
  return raw
}

/**
 * One spelling per directory.
 *
 * `existsSync`/`realpathSync` are best-effort on purpose: a root whose project
 * has been moved or deleted must still be comparable (two sessions recorded in
 * the same vanished directory are still the same project), so a failure keeps
 * the resolved path instead of dropping the row.
 */
export function canonicalRoot(root: string, cwd: string = process.cwd()): string {
  const raw = expandHome(String(root ?? '').trim())
  if (!raw) return ''
  const abs = resolve(cwd, raw)
  let real = abs
  try {
    if (existsSync(abs)) real = realpathSync(abs)
  } catch {
    // A permission error or a race with a delete: the resolved path is still
    // the best answer, and a filter that throws would break the whole list.
  }
  const trimmed = real.length > sep.length ? real.replace(/[\\/]+$/, '') : real
  // Windows paths are case-insensitive: `C:\Repo` and `c:\repo` are one place.
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

/** Classify a stored root against the directory this process is working in. */
export function scopeOf(storedRoot: string, currentRoot: string): SessionScope {
  if (!String(storedRoot ?? '').trim()) return 'unknown'
  const current = canonicalRoot(currentRoot)
  if (!current) return 'unknown'
  return canonicalRoot(storedRoot) === current ? 'current' : 'other'
}

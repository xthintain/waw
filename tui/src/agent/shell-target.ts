/**
 * Which shell this machine runs, and how to start it.
 *
 * Every platform question in the shell path used to be answered by its own
 * `process.platform === 'win32'` — one in `run-shell`, one in `shell-policy`, one in
 * `system-prompt`, one in `approval`, one in the config panel. They could disagree,
 * and they did: the panel offered a shell switch that only ever resolved on Windows,
 * while the prompt told a Linux model to write PowerShell.
 *
 * This module is the one place that decides. Everything else asks it.
 *
 * `shellTarget` and the selection helpers are pure: no spawn, no I/O, no `process`
 * reads that are not parameters — so the Windows and POSIX answers are both
 * testable from one machine. `resolveShellTarget` probes PATH on Windows (cached),
 * because this module is also the one place that may look at what is installed.
 */

import { readdirSync } from 'node:fs'
import { delimiter } from 'node:path'

/** The shell families whose quoting and policy rules actually differ. */
export type ShellFlavor = 'pwsh' | 'posix'

/** A resolved shell: what to run, and what to tell a human about. */
export interface ShellTarget {
  /** Short name as the user knows it: `pwsh`, `cmd`, `bash`, `sh`, `zsh`. */
  name: string
  /** Program to spawn. An absolute path or a bare name resolved through PATH. */
  executable: string
  /** Arguments that make the shell run one command string. */
  argv: string[]
  flavor: ShellFlavor
}

const isWin = process.platform === 'win32'

/**
 * The shells the `/config` panel offers.
 *
 * A cycle, not a menu of everything installed: the panel's job is to let the user
 * reach the common second choice when the default is wrong, and each platform has a
 * different "wrong default". Offering `cmd` on Linux or `zsh` on Windows would be a
 * list of things that cannot be spawned.
 */
export const DEFAULT_SHELLS: readonly string[] = isWin
  ? // `powershell` is here because the resolver picks the in-box 5.1 when pwsh 7
    // is absent. Without it the cycle saw an unknown value and returned the first
    // entry, `pwsh` — the shell the resolver had just found missing.
    ['pwsh', 'powershell', 'cmd', 'bash']
  : ['sh', 'bash', 'zsh']

/** POSIX default. `sh` rather than `bash`: it is the one that is always there. */
export const POSIX_DEFAULT_SHELL = 'sh'

/** Windows default. `pwsh` 7+ is the native path this tool targets. */
export const WIN32_DEFAULT_SHELL = 'pwsh'

export function shellFlavorOf(name: string): ShellFlavor {
  const n = baseName(name)
    .toLowerCase()
    .replace(/\.exe$/, '')
  return n === 'pwsh' || n === 'powershell' ? 'pwsh' : 'posix'
}

function baseName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i >= 0 ? p.slice(i + 1) : p
}

/**
 * What a name means once it is actually spawned.
 *
 * `cmd` and `pwsh` take their command differently (`/c` vs `-EncodedCommand`), and a
 * user is allowed to point `WAW_SHELL_EXECUTABLE` at an absolute path — including one
 * whose basename says nothing (`/usr/local/bin/myshell`). For that last case the
 * flavor falls back to the platform, which is the honest guess: a custom shell on
 * Linux is a POSIX shell far more often than it is PowerShell.
 */
export function shellTarget(
  name: string,
  platform: NodeJS.Platform = process.platform,
): ShellTarget {
  const trimmed = name.trim()
  const bare = baseName(trimmed)
    .toLowerCase()
    .replace(/\.exe$/, '')
  const win = platform === 'win32'

  if (bare === 'cmd') {
    return {
      name: 'cmd',
      executable: win ? 'cmd.exe' : trimmed,
      argv: ['/d', '/s', '/c'],
      flavor: 'posix',
    }
  }
  if (bare === 'pwsh' || bare === 'powershell') {
    // `powershell` is the Windows PowerShell 5.1 binary that ships with the OS;
    // `pwsh` is PowerShell 7+. They take the same argv but are not the same
    // program, and the fallback below needs to name the one it actually found.
    const isWindowsPowerShell = bare === 'powershell'
    return {
      name: isWindowsPowerShell ? 'powershell' : 'pwsh',
      executable:
        win && !/[/\\]/.test(trimmed)
          ? isWindowsPowerShell
            ? 'powershell.exe'
            : 'pwsh.exe'
          : trimmed,
      // The command itself is appended by the caller: pwsh takes it as an
      // `-EncodedCommand` payload, which is why this argv is a prefix, not a
      // complete command line.
      argv: ['-NoProfile', '-NoLogo', '-NonInteractive'],
      flavor: 'pwsh',
    }
  }
  return {
    name: bare || trimmed,
    executable: trimmed,
    argv: ['-c'],
    flavor: 'posix',
  }
}

/** Does an executable exist on this machine? Injected so the choice is testable. */
export type ShellProbe = (executable: string) => boolean

/**
 * Which Windows shell to actually run.
 *
 * `pwsh.exe` is PowerShell 7+, which Windows 11 does NOT ship; a machine that
 * only ever installed it on a dev box left every command tool with ENOENT. Probe
 * before choosing: `pwsh` → in-box `powershell` 5.1 → `cmd`. The pinned
 * `WAW_PWSH_PATH` is trusted as given (that is what pinning means).
 */
export function pickWindowsShell(env: NodeJS.ProcessEnv, probe: ShellProbe): ShellTarget {
  const pwshPath = (env.WAW_PWSH_PATH ?? '').trim()
  if (pwshPath) return shellTarget(pwshPath, 'win32')
  if (probe('pwsh.exe')) return shellTarget('pwsh', 'win32')
  if (probe('powershell.exe')) return shellTarget('powershell', 'win32')
  return shellTarget('cmd', 'win32')
}

/** PATH entries of `env` (Windows env objects may spell the key `Path`). */
function pathEntries(env: NodeJS.ProcessEnv): string {
  return env.PATH ?? env.Path ?? ''
}

/** Compare directory entries the way the platform does. */
function entryName(name: string): string {
  return isWin ? name.toLowerCase() : name
}

/**
 * Does `dir` list `executable`?
 *
 * `existsSync` is not enough on Windows: an App Execution Alias (the winget /
 * Microsoft Store install of PowerShell 7) is a reparse point that `stat` reports
 * as EACCES or ENOENT, while the directory listing and `where.exe` both see it.
 * Reading the directory is the honest probe, and it is what makes "pwsh is
 * installed, use it" true for the most common install on this platform.
 */
function listsExecutable(dir: string, executable: string): boolean {
  try {
    const wanted = entryName(executable)
    return readdirSync(dir).some((entry) => entryName(entry) === wanted)
  } catch {
    // A missing or unreadable PATH entry cannot hold the executable.
    return false
  }
}

/** Look for `executable` in the directories `env` lists on PATH. */
export function probeOnPath(executable: string, env: NodeJS.ProcessEnv): boolean {
  return pathEntries(env)
    .split(delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
    .some((dir) => listsExecutable(dir, executable))
}

/**
 * `resolveShellTarget` is called on every command, so probing PATH each time
 * would pay a directory stat per PATH entry per tool call. The answer only
 * changes when PATH (or a pin) does, so key the cache by exactly those.
 */
const resolvedCache = new Map<string, ShellTarget>()

/**
 * The shell in force, from the environment this process was started with.
 *
 * `WAW_SHELL_EXECUTABLE` wins so a user (or the `/config` panel) can override it;
 * `WAW_PWSH_PATH` is the older, narrower knob for pinning pwsh when PATH is empty,
 * and is kept so existing setups keep working.
 */
export function resolveShellTarget(
  env: NodeJS.ProcessEnv = process.env,
  probe?: ShellProbe,
): ShellTarget {
  const preferred = (env.WAW_SHELL_EXECUTABLE ?? '').trim()
  if (preferred) return shellTarget(preferred)
  if (!isWin) return shellTarget(POSIX_DEFAULT_SHELL)

  // An injected probe is the test seam; it must not share the production cache.
  if (probe) return pickWindowsShell(env, probe)

  const key = `${(env.WAW_PWSH_PATH ?? '').trim()}\u0000${pathEntries(env)}`
  const cached = resolvedCache.get(key)
  if (cached) return cached
  const target = pickWindowsShell(env, (exe) => probeOnPath(exe, env))
  resolvedCache.set(key, target)
  return target
}

/**
 * The shell in one phrase, for a prompt, a tool description or an approval dialog.
 *
 * Names the SHELL, not the platform — callers that already say the OS (the system
 * prompt does) would otherwise produce "Linux + Linux sh". Where the platform is the
 * caller's context and not its point, `platformName()` is right there.
 */
export function shellHint(target: ShellTarget = resolveShellTarget()): string {
  // Name the version honestly: Windows PowerShell 5.1 is not PowerShell 7+.
  if (target.name === 'powershell') return 'powershell 5.1'
  return target.flavor === 'pwsh' ? 'pwsh 7+' : target.name
}

/** The OS this process runs on, named the way a human would say it. */
export function platformName(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'Windows'
  if (platform === 'darwin') return 'macOS'
  return 'Linux'
}

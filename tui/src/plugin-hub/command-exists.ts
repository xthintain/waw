/**
 * Can this machine actually run that command?
 *
 * The MCP SDK reports a failed SPAWN as `MCP error -32000: Connection closed`:
 * the child never started, so the transport closes and the protocol layer has
 * nothing else to say. A user who mistyped a program name — or whose plugin points
 * at something that is not installed — reads "Connection closed", which names
 * neither the program nor the problem.
 *
 * The check is used ONLY to explain a failure that already happened (see
 * `McpConnection.connect`). It is never a preflight gate: a false negative here
 * would refuse a plugin that would have worked, and a missed diagnosis only costs
 * the generic message. That asymmetry is the whole reason for the placement.
 */
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

/** Windows needs PATHEXT: `node` resolves to `node.EXE`, and `existsSync` can't guess. */
function extensions(env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== 'win32') return ['']
  const raw = env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD'
  return ['', ...raw.split(';').filter(Boolean)]
}

/** PATH, under either spelling Windows uses. */
function pathDirs(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATH ?? env.Path ?? ''
  return raw.split(delimiter).filter(Boolean)
}

/**
 * Whether `command` resolves — as a path if it names one, else by searching PATH.
 *
 * Case matters on Windows only in theory (its filesystem is case-insensitive), so
 * the name is tried as written plus with each known extension.
 */
export function commandExists(command: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!command.trim()) return false
  // A path is a path: `./run.sh`, `C:\tools\x.exe`, `../bin/y`.
  if (command.includes('/') || command.includes('\\')) return existsSync(command)
  const exts = extensions(env)
  for (const dir of pathDirs(env)) {
    for (const ext of exts) {
      if (existsSync(join(dir, command + ext))) return true
    }
  }
  return false
}

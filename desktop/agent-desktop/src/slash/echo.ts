/**
 * A transcript line that is a slash command, not prose.
 *
 * A command such as `/init` sends a long instruction to the model. The host now
 * records the command itself as the user block (`display` on `/run`), so the
 * bubble can draw `/init` the way the person typed it. This parser is also what
 * replays older history: a saved block either holds the command (new) or the
 * expansion (old) — only the command form matches a known name.
 */
import { TUI_SLASH_COMMANDS } from './tui-commands'

export type SlashEcho = {
  command: string
  args: string
}

const NAMES = new Set(TUI_SLASH_COMMANDS.map((command) => command.name))

/**
 * `null` unless the whole text is `/name` plus optional arguments.
 *
 * The name must be one the shell knows: a message that merely starts with a
 * slash (`/etc/hosts 里这条记录有问题`) is prose and stays a bubble.
 */
export function splitSlashEcho(text: string): SlashEcho | null {
  const trimmed = text.trim()
  const match = /^\/([a-z][a-z0-9-]*)(?:[ \t]+([\s\S]*))?$/.exec(trimmed)
  if (!match) return null
  const command = match[1]!
  if (!NAMES.has(command)) return null
  return { command, args: (match[2] ?? '').trim() }
}

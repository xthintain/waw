/** Slash-command registry — the `/` palette's data + a pure filter. Handlers live in the app/reducer. */

export interface Command {
  name: string // the slash command, without the leading '/'
  desc: string
  kb?: string // keybinding hint, e.g. 'Ctrl+N'
}

export const commands: Command[] = [
  { name: 'new', desc: 'start a fresh session', kb: 'Ctrl+N' },
  { name: 'resume', desc: 'resume a past session by id', kb: 'Ctrl+R' },
  { name: 'clear', desc: 'clear the viewport', kb: '' },
  { name: 'tools', desc: 'open the tool inventory', kb: '' },
  { name: 'plugins', desc: 'open the plugin registry', kb: '' },
  { name: 'help', desc: 'show help', kb: '' },
]

/** Filter the command list by a prefix/query (the text a user types after `/`). */
export function filterCommands(query: string): Command[] {
  const q = query.trim().toLowerCase()
  if (!q) return commands
  return commands.filter((c) => c.name.startsWith(q) || c.desc.toLowerCase().includes(q))
}

/** Slash-command registry — the palette's data + a pure name/description filter. */

export interface Command {
  name: string // the slash command, without the leading '/'
  desc: string
  kb?: string // keybinding hint, e.g. 'Ctrl+N'
}

export const commands: Command[] = [
  { name: 'new', desc: 'start a fresh session', kb: 'Ctrl+N' },
  { name: 'resume', desc: 'resume a past session (in this directory)', kb: '' },
  { name: 'clear', desc: 'clear the viewport', kb: '' },
  { name: 'compact', desc: 'compact the conversation context now', kb: '' },
  {
    name: 'reasoning',
    desc: 'reasoning effort: /reasoning [off|none|minimal|low|medium|high|xhigh|max]',
    kb: 'Ctrl+R',
  },
  { name: 'tools', desc: 'open the tool inventory', kb: '' },
  { name: 'plugins', desc: 'open the plugin registry', kb: '' },
  { name: 'modules', desc: 'what this program is made of', kb: '' },
  { name: 'config', desc: 'open the config panel', kb: '' },
  { name: 'model', desc: 'choose the model of the active provider', kb: '' },
  { name: 'help', desc: 'show help', kb: '' },
  { name: 'quit', desc: 'quit waw', kb: 'Ctrl+C' },
]

/** Filter the registry by a command-name prefix or a description substring. */
export function filterCommands(query: string): Command[] {
  const q = query.trim().toLowerCase()
  if (!q) return commands
  return commands.filter((c) => c.name.startsWith(q) || c.desc.toLowerCase().includes(q))
}

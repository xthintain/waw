import { useSyncExternalStore } from 'react'
import { getPluginSlashCommands, getPlugins, subscribePlugins } from '../plugin/registry'
import type { ActiveTrigger } from '../slash/parse'
import { SLASH_COMMANDS } from '../slash/registry'

type SlashSuggestProps = {
  trigger: ActiveTrigger | null
  onPick: (insertText: string) => void
}

export function SlashSuggest({ trigger, onPick }: SlashSuggestProps) {
  const plugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins)
  if (!trigger || trigger.prefix !== '/') return null
  const q = trigger.query.toLowerCase()
  const match = (cmd: { name: string; description: string }) =>
    !q || cmd.name.startsWith(q) || cmd.description.includes(q)
  const builtins = SLASH_COMMANDS.filter(match)
  const fromPlugins = getPluginSlashCommands(plugins).filter(match)
  const items = (
    q ? [...fromPlugins, ...builtins] : [...builtins.slice(0, 6), ...fromPlugins]
  ).slice(0, 8)
  if (items.length === 0) return null

  return (
    <ul className="slash-suggest" role="listbox" aria-label="斜杠命令">
      {items.map((cmd) => (
        <li key={cmd.name}>
          <button
            type="button"
            role="option"
            onMouseDown={(event) => {
              event.preventDefault()
              onPick(`/${cmd.name}${cmd.argsRequired ? ' ' : ' '}`)
            }}
          >
            <strong>/{cmd.name}</strong>
            <span>{cmd.description}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

import { keyChips } from '../command/registry'
import { useDesktop } from '../store'

/** Command hints follow the user's bindings; Ctrl+K is the palette's own key. */
const HINTS: { commandId: string | null; keys?: string; label: string }[] = [
  { commandId: 'model.pick', label: '模型' },
  { commandId: 'view.standard', label: '标准' },
  { commandId: null, keys: 'Ctrl+K', label: '命令' },
]

export function FocusHints() {
  const { commands } = useDesktop()
  const keysOf = new Map(commands.map((command) => [command.id, command.keys]))
  const hints: { label: string; keys: string | null }[] = HINTS.map((hint) => ({
    label: hint.label,
    keys: hint.commandId === null ? (hint.keys ?? null) : (keysOf.get(hint.commandId) ?? null),
  }))
  const shown = hints.filter((hint): hint is { label: string; keys: string } => hint.keys !== null)

  return (
    <ul className="focus-hint-list" aria-label="快捷键">
      {shown.map((hint) => (
        <li key={hint.label}>
          <span className="focus-hint-keys">
            {keyChips(hint.keys).map((chip) => (
              <kbd key={chip}>{chip}</kbd>
            ))}
          </span>
          <span>{hint.label}</span>
        </li>
      ))}
    </ul>
  )
}

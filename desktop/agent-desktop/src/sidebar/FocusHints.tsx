import { keyChips } from '../command/registry'

const HINTS = [
  { keys: 'Ctrl+M', label: '切换模型' },
  { keys: 'Ctrl+K', label: '命令面板' },
  { keys: 'Ctrl+1', label: '标准模式' },
] as const

export function FocusHints() {
  return (
    <ul className="focus-hint-list" aria-label="快捷键">
      {HINTS.map((hint) => (
        <li key={hint.keys}>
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

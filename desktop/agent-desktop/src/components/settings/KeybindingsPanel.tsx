// 设置 → 快捷键：按命令组列出按键与冲突。
import { keyChips, type ResolvedCommand } from '../../command/registry'
import { Section } from './SettingsRow'

function KeyTable({ commands }: { commands: ResolvedCommand[] }) {
  const groups: { name: string; items: ResolvedCommand[] }[] = []
  for (const command of commands) {
    let group = groups.find((item) => item.name === command.group)
    if (!group) {
      group = { name: command.group, items: [] }
      groups.push(group)
    }
    group.items.push(command)
  }

  return (
    <div className="key-table">
      {groups.map((group) => (
        <div key={group.name} className="key-group">
          <p className="settings-row-note">{group.name}</p>
          {group.items.map((command) => (
            <div key={command.id} className={command.conflictWith ? 'key-row conflict' : 'key-row'}>
              <span className="key-name">
                {command.label}
                {command.source === 'plugin' ? <i className="chip">插件</i> : null}
              </span>
              {command.conflictWith ? (
                <span className="key-conflict">与「{command.conflictWith}」冲突</span>
              ) : null}
              <span className="key-caps">
                {command.keys ? (
                  keyChips(command.keys).map((chip) => (
                    <kbd key={chip} className="cap">
                      {chip}
                    </kbd>
                  ))
                ) : (
                  <span className="key-none">仅命令栏</span>
                )}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function KeybindingsPanel({ commands }: { commands: ResolvedCommand[] }) {
  return (
    <Section title="快捷键">
      <KeyTable commands={commands} />
    </Section>
  )
}

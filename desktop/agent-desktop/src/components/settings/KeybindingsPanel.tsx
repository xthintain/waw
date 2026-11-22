/**
 * 设置 → 快捷键：改键、解绑、恢复默认。
 *
 * 行里显示的是 `buildCommands` 解析后的结果（默认值 + 用户覆盖），点按右侧
 * 按键进入捕获：按下组合键保存，Backspace/Delete 解绑（命令仍在命令栏），
 * Esc 放弃。插件命令的按键由插件自己的契约决定，这里只读。
 */
import { useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { keyChips, type ResolvedCommand } from '../../command/registry'
import {
  acceleratorFromEvent,
  isReservedAccelerator,
  withoutKeybinding,
  type KeybindingOverrides,
} from '../../settings/keybindings'
import { getAppSettings, patchAppSettings, subscribeAppSettings } from '../../settings/app-settings'

function currentOverrides(): KeybindingOverrides {
  return getAppSettings().keybindings
}

function KeyCaps({ keys }: { keys: string }) {
  return (
    <span className="key-caps">
      {keyChips(keys).map((chip) => (
        <kbd key={chip} className="cap">
          {chip}
        </kbd>
      ))}
    </span>
  )
}

export function KeybindingsPanel({ commands }: { commands: ResolvedCommand[] }) {
  const overrides = useSyncExternalStore(subscribeAppSettings, currentOverrides, currentOverrides)
  const [capturing, setCapturing] = useState<string | null>(null)
  const [hint, setHint] = useState('')

  const groups: { name: string; items: ResolvedCommand[] }[] = []
  for (const command of commands) {
    let group = groups.find((item) => item.name === command.group)
    if (!group) {
      group = { name: command.group, items: [] }
      groups.push(group)
    }
    group.items.push(command)
  }

  const assign = (command: ResolvedCommand, keys: string | null) => {
    patchAppSettings({ keybindings: { ...overrides, [command.id]: keys } })
    setCapturing(null)
    setHint('')
  }

  const restore = (command: ResolvedCommand) => {
    patchAppSettings({ keybindings: withoutKeybinding(overrides, command.id) })
    setCapturing(null)
    setHint('')
  }

  const capture = (event: KeyboardEvent<HTMLButtonElement>, command: ResolvedCommand) => {
    if (capturing !== command.id) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      setCapturing(null)
      setHint('')
      return
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      assign(command, null)
      return
    }
    const next = acceleratorFromEvent(event)
    if (!next) {
      setHint('再加一个修饰键')
      return
    }
    if (isReservedAccelerator(next)) {
      setHint('Ctrl+K / Ctrl+Shift+P 固定用于命令栏')
      return
    }
    assign(command, next)
  }

  const edited = Object.keys(overrides).length > 0

  return (
    <section className="settings-section">
      <header className="settings-section-head">
        <div className="settings-section-copy">
          <h3>快捷键</h3>
        </div>
        {edited ? (
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              patchAppSettings({ keybindings: {} })
              setCapturing(null)
              setHint('')
            }}
          >
            恢复默认
          </button>
        ) : null}
      </header>

      {hint ? (
        <p className="settings-row-note" role="status">
          {hint}
        </p>
      ) : null}

      <div className="key-table">
        {groups.map((group) => (
          <div key={group.name} className="key-group">
            <p className="settings-row-note">{group.name}</p>
            {group.items.map((command) => {
              const overridden = Object.prototype.hasOwnProperty.call(overrides, command.id)
              const capturingNow = capturing === command.id
              const rowClass = ['key-row', command.conflictWith ? 'conflict' : '']
                .filter(Boolean)
                .join(' ')
              return (
                <div key={command.id} className={rowClass}>
                  <span className="key-name">
                    {command.label}
                    {command.source === 'plugin' ? <i className="chip">插件</i> : null}
                  </span>
                  {command.conflictWith ? (
                    <span className="key-conflict">与「{command.conflictWith}」冲突</span>
                  ) : null}
                  {command.source === 'plugin' ? (
                    command.keys ? (
                      <KeyCaps keys={command.keys} />
                    ) : (
                      <span className="key-none">仅命令栏</span>
                    )
                  ) : (
                    <>
                      <button
                        type="button"
                        className="key-edit"
                        data-capturing={capturingNow || undefined}
                        aria-label={`修改快捷键：${command.label}，当前 ${command.keys ?? '仅命令栏'}`}
                        onClick={() => {
                          setCapturing(capturingNow ? null : command.id)
                          setHint('')
                        }}
                        onBlur={() => {
                          // Losing focus ends capture; the click that moved focus
                          // already had its own meaning.
                          if (capturingNow) {
                            setCapturing(null)
                            setHint('')
                          }
                        }}
                        onKeyDown={(event) => capture(event, command)}
                      >
                        {capturingNow ? (
                          <span className="key-capture">按下组合键…</span>
                        ) : command.keys ? (
                          <KeyCaps keys={command.keys} />
                        ) : (
                          <span className="key-none">仅命令栏</span>
                        )}
                      </button>
                      {overridden ? (
                        <button
                          type="button"
                          className="btn ghost key-reset"
                          onClick={() => restore(command)}
                        >
                          恢复默认
                        </button>
                      ) : null}
                    </>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </section>
  )
}

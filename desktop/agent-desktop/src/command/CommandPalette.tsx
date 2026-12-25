import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react'
import { KeybindingsPanel } from '../components/settings/KeybindingsPanel'
import { UiSlot } from '../plugin/UiSlot'
import { getAppSettings, patchAppSettings, subscribeAppSettings } from '../settings/app-settings'
import {
  acceleratorFromEvent,
  isReservedAccelerator,
  withoutKeybinding,
  type KeybindingOverrides,
} from '../settings/keybindings'
import { useDesktop } from '../store'
import { keyChips, type ResolvedCommand } from './registry'

type Entry = { command: ResolvedCommand; index: number }
type Group = { name: string; entries: Entry[] }

function currentOverrides(): KeybindingOverrides {
  return getAppSettings().keybindings
}

function groupCommands(commands: ResolvedCommand[], query: string): Group[] {
  const needle = query.trim().toLowerCase()
  const groups: Group[] = []
  let index = 0
  for (const command of commands) {
    if (needle && !command.label.toLowerCase().includes(needle)) continue
    let group = groups.find((item) => item.name === command.group)
    if (!group) {
      group = { name: command.group, entries: [] }
      groups.push(group)
    }
    group.entries.push({ command, index })
    index += 1
  }
  return groups
}

export function CommandPalette() {
  const { state, dispatch, commands } = useDesktop()
  const overrides = useSyncExternalStore(subscribeAppSettings, currentOverrides, currentOverrides)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [capturingId, setCapturingId] = useState<string | null>(null)
  const [captureHint, setCaptureHint] = useState('')
  const [showAllKeys, setShowAllKeys] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const open = state.palette

  const groups = useMemo(() => groupCommands(commands, query), [commands, query])
  const flat = useMemo(() => groups.flatMap((group) => group.entries), [groups])
  const current = flat[active]?.command

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    setQuery('')
    setActive(0)
    setCapturingId(null)
    setCaptureHint('')
    setShowAllKeys(false)
    inputRef.current?.focus()
    return () => {
      if (previous?.isConnected) previous.focus()
    }
  }, [open])

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current])

  if (!open) return null

  const run = (command: ResolvedCommand | undefined) => {
    if (!command || !command.enabled) return
    dispatch({ type: 'palette', open: false })
    command.run()
  }

  const assignKey = (commandId: string, keys: string | null) => {
    patchAppSettings({ keybindings: { ...overrides, [commandId]: keys } })
    setCapturingId(null)
    setCaptureHint('')
  }

  const resetKey = (commandId: string) => {
    patchAppSettings({ keybindings: withoutKeybinding(overrides, commandId) })
    setCapturingId(null)
    setCaptureHint('')
  }

  const handleCaptureKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    command: ResolvedCommand,
  ) => {
    if (capturingId !== command.id) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      setCapturingId(null)
      setCaptureHint('')
      inputRef.current?.focus()
      return
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      assignKey(command.id, null)
      inputRef.current?.focus()
      return
    }
    const next = acceleratorFromEvent(event)
    if (!next) {
      setCaptureHint('再加一个修饰键')
      return
    }
    if (isReservedAccelerator(next)) {
      setCaptureHint('Ctrl+K / Ctrl+Shift+P 固定用于命令栏')
      return
    }
    assignKey(command.id, next)
    inputRef.current?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (capturingId) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (flat.length === 0) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((value) => (value + step + flat.length) % flat.length)
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      setActive(0)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      setActive(Math.max(flat.length - 1, 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      run(current)
    }
  }

  return (
    <UiSlot id="palette">
      <div
        className="modal-back palette-back"
        role="presentation"
        onMouseDown={() => dispatch({ type: 'palette', open: false })}
      >
        <div
          className={showAllKeys ? 'palette is-keys-open' : 'palette'}
          role="dialog"
          aria-modal="true"
          aria-label="命令栏"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="palette-search">
            <svg
              width="18"
              height="18"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              aria-hidden="true"
            >
              <circle cx="7" cy="7" r="4.4" />
              <path d="M10.4 10.4 13.5 13.5" strokeLinecap="round" />
            </svg>
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setActive(0)
              }}
              onKeyDown={onKeyDown}
              placeholder="输入命令或搜索…（点击行尾快捷键即可直接改键）"
              aria-label="命令"
              aria-controls="palette-list"
              aria-activedescendant={current?.id}
              autoComplete="off"
            />
            <kbd className="cap">Esc</kbd>
          </div>
          {captureHint ? (
            <p className="palette-capture-hint" role="status">
              {captureHint}
            </p>
          ) : null}
          {showAllKeys ? (
            <div
              className="palette-keybindings-drawer"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setShowAllKeys(false)
                }
              }}
            >
              <UiSlot id="settings.keybindings">
                <KeybindingsPanel commands={commands} />
              </UiSlot>
            </div>
          ) : (
            <ul className="palette-list" id="palette-list" role="listbox" ref={listRef}>
              {groups.map((group) => (
                <li key={group.name} role="presentation">
                  <p className="palette-group">{group.name}</p>
                  <ul role="presentation">
                    {group.entries.map(({ command, index }) => {
                      const isOverridden = Object.prototype.hasOwnProperty.call(
                        overrides,
                        command.id,
                      )
                      const isCapturing = capturingId === command.id
                      return (
                        <li
                          key={command.id}
                          id={command.id}
                          role="option"
                          aria-selected={index === active}
                          className={rowClass(command, index === active)}
                          onMouseMove={() => setActive(index)}
                          onMouseDown={(event) => {
                            event.preventDefault()
                            if (capturingId) return
                            run(command)
                          }}
                        >
                          <span className="palette-row-label">{command.label}</span>
                          {command.conflictWith ? (
                            <span className="palette-conflict">
                              与「{command.conflictWith}」冲突
                            </span>
                          ) : null}
                          <span
                            className="palette-keys"
                            onMouseDown={(event) => event.stopPropagation()}
                          >
                            {command.source === 'plugin' ? (
                              command.keys ? (
                                keyChips(command.keys).map((chip) => (
                                  <kbd key={chip} className="cap">
                                    {chip}
                                  </kbd>
                                ))
                              ) : (
                                <span className="palette-key-none">插件</span>
                              )
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className={
                                    isCapturing ? 'palette-key-btn capturing' : 'palette-key-btn'
                                  }
                                  title="点击修改快捷键（Backspace 解绑 / Esc 取消）"
                                  aria-label={`修改快捷键：${command.label}`}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    setCapturingId(isCapturing ? null : command.id)
                                    setCaptureHint(
                                      isCapturing
                                        ? ''
                                        : '按下组合键保存 · Backspace 解绑 · Esc 取消',
                                    )
                                  }}
                                  onBlur={() => {
                                    if (isCapturing) {
                                      setCapturingId(null)
                                      setCaptureHint('')
                                    }
                                  }}
                                  onKeyDown={(event) => handleCaptureKeyDown(event, command)}
                                >
                                  {isCapturing ? (
                                    <span className="palette-key-capture">按下组合键…</span>
                                  ) : command.keys ? (
                                    keyChips(command.keys).map((chip) => (
                                      <kbd key={chip} className="cap">
                                        {chip}
                                      </kbd>
                                    ))
                                  ) : (
                                    <span className="palette-key-none">绑定…</span>
                                  )}
                                </button>
                                {isOverridden ? (
                                  <button
                                    type="button"
                                    className="palette-key-reset"
                                    title="恢复默认快捷键"
                                    aria-label={`恢复默认快捷键：${command.label}`}
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      resetKey(command.id)
                                    }}
                                  >
                                    ↺
                                  </button>
                                ) : null}
                              </>
                            )}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                </li>
              ))}
              {flat.length === 0 ? <li className="palette-empty">没有匹配的命令</li> : null}
            </ul>
          )}
          <div className="palette-foot">
            <span>↑↓ 移动 · Enter 执行 · 点击按键改键 · Esc 关闭</span>
            <button
              type="button"
              className="palette-foot-toggle"
              aria-expanded={showAllKeys}
              onClick={() => setShowAllKeys((value) => !value)}
            >
              {showAllKeys ? '返回命令列表' : '全部快捷键设置…'}
            </button>
          </div>
        </div>
      </div>
    </UiSlot>
  )
}

function rowClass(command: ResolvedCommand, active: boolean): string {
  const classes = ['palette-row']
  if (active) classes.push('on')
  if (!command.enabled) classes.push('off')
  if (command.conflictWith) classes.push('conflict')
  return classes.join(' ')
}

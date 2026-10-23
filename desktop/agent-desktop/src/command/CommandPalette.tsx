import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { keyChips, type ResolvedCommand } from './registry'
import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'

type Entry = { command: ResolvedCommand; index: number }
type Group = { name: string; entries: Entry[] }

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
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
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

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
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
          className="palette"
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
              placeholder="输入命令或搜索…"
              aria-label="命令"
              aria-controls="palette-list"
              aria-activedescendant={current?.id}
              autoComplete="off"
            />
            <kbd className="cap">Esc</kbd>
          </div>
          <ul className="palette-list" id="palette-list" role="listbox" ref={listRef}>
            {groups.map((group) => (
              <li key={group.name} role="presentation">
                <p className="palette-group">{group.name}</p>
                <ul role="presentation">
                  {group.entries.map(({ command, index }) => (
                    <li
                      key={command.id}
                      id={command.id}
                      role="option"
                      aria-selected={index === active}
                      className={rowClass(command, index === active)}
                      onMouseMove={() => setActive(index)}
                      onMouseDown={(event) => {
                        event.preventDefault()
                        run(command)
                      }}
                    >
                      <span className="palette-row-label">{command.label}</span>
                      {command.conflictWith ? (
                        <span className="palette-conflict">与「{command.conflictWith}」冲突</span>
                      ) : null}
                      <span className="palette-keys">
                        {command.keys
                          ? keyChips(command.keys).map((chip) => (
                              <kbd key={chip} className="cap">
                                {chip}
                              </kbd>
                            ))
                          : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
            {flat.length === 0 ? <li className="palette-empty">没有匹配的命令</li> : null}
          </ul>
          <p className="palette-foot">↑↓ 移动 · Enter 执行 · Esc 关闭</p>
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

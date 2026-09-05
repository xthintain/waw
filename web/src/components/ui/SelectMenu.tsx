import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { AccordionChevron } from './chrome'

export type SelectMenuOption = {
  value: string
  label: string
  description?: string
  group?: string
  icon?: ReactNode
  disabled?: boolean
}

type SelectMenuProps = {
  value: string
  options: SelectMenuOption[]
  onChange: (value: string) => void
  disabled?: boolean
  placeholder?: string
  leading?: ReactNode
  className?: string
  menuClassName?: string
  portal?: boolean
  placement?: 'bottom' | 'top'
  'aria-label'?: string
}

export function SelectMenu({
  value,
  options,
  onChange,
  disabled,
  placeholder = '请选择',
  leading,
  className = '',
  menuClassName = '',
  portal = false,
  placement = 'bottom',
  'aria-label': ariaLabel,
}: SelectMenuProps) {
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [menuBox, setMenuBox] = useState<CSSProperties | undefined>()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listboxId = useId()

  const flat = useMemo(() => options.filter((o) => !o.disabled), [options])
  const selected = options.find((o) => o.value === value)
  const groups = useMemo(() => {
    const map = new Map<string | undefined, SelectMenuOption[]>()
    for (const opt of options) {
      const key = opt.group
      const arr = map.get(key) ?? []
      arr.push(opt)
      map.set(key, arr)
    }
    return [...map.entries()]
  }, [options])

  useEffect(() => {
    if (!open) return
    const idx = Math.max(
      0,
      flat.findIndex((o) => o.value === value),
    )
    setHighlight(idx)
    queueMicrotask(() => listRef.current?.focus())
  }, [open, value, flat])

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node
      if (rootRef.current?.contains(t) || listRef.current?.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${highlight}"]`)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [open, highlight])

  useLayoutEffect(() => {
    if (!open || !portal) {
      setMenuBox(undefined)
      return
    }
    const place = (): void => {
      const r = triggerRef.current?.getBoundingClientRect()
      if (!r) return
      const width = Math.max(r.width, 220)
      const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8)
      setMenuBox(
        placement === 'top'
          ? {
              position: 'fixed',
              left,
              width,
              bottom: window.innerHeight - r.top + 6,
              top: 'auto',
              zIndex: 90,
            }
          : {
              position: 'fixed',
              left,
              width,
              top: r.bottom + 6,
              zIndex: 90,
            },
      )
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, portal, placement])

  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      setOpen(true)
    }
  }

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlight((i) => Math.min(flat.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlight((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const opt = flat[highlight]
      if (opt) pick(opt.value)
    } else if (e.key === 'Home') {
      e.preventDefault()
      setHighlight(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      setHighlight(Math.max(0, flat.length - 1))
    }
  }

  let flatIndex = -1
  const menu = open ? (
    <div
      ref={listRef}
      id={listboxId}
      role="listbox"
      tabIndex={-1}
      aria-activedescendant={flat[highlight] ? `${listboxId}-opt-${highlight}` : undefined}
      onKeyDown={onListKey}
      className={`${portal ? 'gemini-theme ' : ''}ui-select-menu ${menuClassName}`}
      style={portal ? menuBox : undefined}
    >
      {options.length === 0 ? (
        <div className="ui-select-menu__empty">{placeholder}</div>
      ) : (
        groups.map(([group, items]) => (
          <div key={group ?? '__ungrouped'} className="ui-select-menu__group" role="group">
            {group ? <div className="ui-select-menu__group-label">{group}</div> : null}
            {items.map((opt) => {
              if (!opt.disabled) flatIndex += 1
              const idx = flatIndex
              const active = opt.value === value
              const hi = !opt.disabled && idx === highlight
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  id={!opt.disabled ? `${listboxId}-opt-${idx}` : undefined}
                  data-idx={!opt.disabled ? idx : undefined}
                  aria-selected={active}
                  disabled={opt.disabled}
                  className={`ui-select-menu__option ${active ? 'is-selected' : ''} ${
                    hi ? 'is-highlight' : ''
                  }`}
                  onMouseEnter={() => {
                    if (!opt.disabled) setHighlight(idx)
                  }}
                  onClick={() => {
                    if (!opt.disabled) pick(opt.value)
                  }}
                >
                  {opt.icon ? <span className="ui-select-menu__icon">{opt.icon}</span> : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{opt.label}</span>
                    {opt.description ? (
                      <span className="mt-0.5 block truncate text-[11px] opacity-70">
                        {opt.description}
                      </span>
                    ) : null}
                  </span>
                  {active ? <span className="ui-select-menu__check">✓</span> : null}
                </button>
              )
            })}
          </div>
        ))
      )}
    </div>
  ) : null

  return (
    <div ref={rootRef} className={`relative min-w-0 ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-label={ariaLabel}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={onTriggerKey}
        className={`ui-select-trigger ${leading ? 'ui-select-trigger--icon' : ''} ${
          open ? 'ui-select-trigger--open' : ''
        }`}
      >
        {leading ? <span className="ui-select-trigger__leading">{leading}</span> : null}
        <span className="min-w-0 flex-1 truncate text-left">{selected?.label ?? placeholder}</span>
        <AccordionChevron expanded={open} className="ui-select-trigger__chevron" />
      </button>
      {portal && typeof document !== 'undefined' && menu ? createPortal(menu, document.body) : menu}
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FieldOption } from '../../plugin/types'

/**
 * Menu is portaled to `document.body`.
 * The settings pane scrolls (`overflow: auto`); an absolute menu inside it is
 * clipped, so the click lands on whatever sits underneath — the choice never
 * commits and the list stays open.
 */
export function ThemeSelect({
  value,
  options,
  ariaLabel,
  onChange,
  disabled,
}: {
  value: string
  options: FieldOption[]
  ariaLabel: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLUListElement>(null)
  const [box, setBox] = useState<{ top: number; left: number; width: number } | null>(null)
  const label = options.find((option) => option.value === value)?.label ?? (value || '请选择')

  function place() {
    const trigger = rootRef.current?.querySelector('button')
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    setBox({ top: rect.bottom + 4, left: rect.left, width: rect.width })
  }

  useEffect(() => {
    if (!open) return
    place()
    const onDoc = (event: MouseEvent) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    const onScroll = () => setOpen(false)
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onScroll)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open])

  function choose(next: string) {
    onChange(next)
    setOpen(false)
  }

  return (
    <div className={open ? 'theme-select open' : 'theme-select'} ref={rootRef}>
      <button
        type="button"
        className="theme-select-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onMouseDown={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
        onClick={() => {
          if (disabled) return
          setOpen((current) => !current)
        }}
      >
        <span className="theme-select-value">{label}</span>
        <svg
          className="theme-select-chevron"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          aria-hidden
        >
          <path
            d="M3 4.5l3 3 3-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && box
        ? createPortal(
            <ul
              ref={menuRef}
              className="theme-select-menu"
              role="listbox"
              aria-label={ariaLabel}
              style={{
                position: 'fixed',
                top: box.top,
                left: box.left,
                width: box.width,
                right: 'auto',
              }}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {options.map((option) => (
                <li key={option.value}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={option.value === value}
                    className={option.value === value ? 'on' : undefined}
                    onMouseDown={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      choose(option.value)
                    }}
                  >
                    {option.label}
                  </button>
                </li>
              ))}
            </ul>,
            document.body,
          )
        : null}
    </div>
  )
}

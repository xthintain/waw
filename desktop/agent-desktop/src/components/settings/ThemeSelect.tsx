import { Fragment, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { uiZoom } from '../../lib/zoom'
import type { FieldOption } from '../../plugin/types'

/**
 * Menu is portaled to `document.body`.
 * The settings pane scrolls (`overflow: auto`); an absolute menu inside it is
 * clipped, so the click lands on whatever sits underneath — the choice never
 * commits and the list stays open.
 *
 * The portal sits inside `documentElement`, where the appearance settings apply
 * CSS `zoom`; rects and `innerWidth` are screen pixels, `top`/`left`/`width` are
 * layout lengths. Every value is therefore measured and clamped in screen
 * pixels first and divided by the zoom on the way in, or the menu drifts away
 * from its trigger at anything but 100%.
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
    const zoom = uiZoom()
    const rect = trigger.getBoundingClientRect()
    const width = Math.min(rect.width, window.innerWidth - 16)
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8)
    setBox({ top: (rect.bottom + 4) / zoom, left: left / zoom, width: width / zoom })
  }

  // The list can be taller than the space under its trigger (the wallpaper
  // section's theme list is). Flip it above the trigger, or clamp it inside the
  // viewport, once it has been laid out. Measured in screen pixels — the menu's
  // `offsetHeight` is a layout length, so it is scaled up first.
  useEffect(() => {
    if (!open || !box) return
    const menu = menuRef.current
    const trigger = rootRef.current?.querySelector('button')
    if (!menu || !trigger) return
    const zoom = uiZoom()
    const height = menu.offsetHeight * zoom
    const top = trigger.getBoundingClientRect().top
    const maxBottom = window.innerHeight - 8
    let next = box.top * zoom
    if (next + height > maxBottom) {
      next = top - 4 - height
      if (next < 8 || next + height > maxBottom) next = Math.max(8, maxBottom - height)
    }
    const nextTop = next / zoom
    if (Math.abs(nextTop - box.top) > 1) setBox({ ...box, top: nextTop })
  }, [open, box])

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
              {options.map((option, index) => (
                <Fragment key={option.value}>
                  {option.group && options[index - 1]?.group !== option.group ? (
                    <li className="theme-select-group" role="presentation">
                      {option.group}
                    </li>
                  ) : null}
                  <li>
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
                </Fragment>
              ))}
            </ul>,
            document.body,
          )
        : null}
    </div>
  )
}

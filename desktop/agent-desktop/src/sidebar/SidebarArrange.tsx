import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Icon } from '../components/ui/Icon'
import { Tip } from '../components/ui/Tip'
import {
  ARRANGE_LABEL,
  getSidebarPrefs,
  setSidebarPrefs,
  subscribeSidebarPrefs,
  type SessionArrange,
} from './prefs'

const OPTIONS: SessionArrange[] = ['updated', 'default', 'name']

export function SidebarArrange() {
  const prefs = useSyncExternalStore(subscribeSidebarPrefs, getSidebarPrefs, getSidebarPrefs)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Esc closes this menu; it must not reach the shell's 中断 binding.
      event.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div className="sidebar-arrange" ref={rootRef}>
      <Tip label={`排列 · ${ARRANGE_LABEL[prefs.arrange]}`}>
        <button
          type="button"
          className={open ? 'arrange-trigger on' : 'arrange-trigger'}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={menuId}
          aria-label={`排列 · ${ARRANGE_LABEL[prefs.arrange]}`}
          onClick={() => setOpen((value) => !value)}
        >
          <Icon name="sort" size={12} />
          <CaretIcon />
        </button>
      </Tip>
      {open ? (
        <div className="arrange-menu" id={menuId} role="menu">
          {OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              role="menuitemradio"
              aria-checked={prefs.arrange === option}
              className={prefs.arrange === option ? 'on' : undefined}
              onClick={() => {
                setSidebarPrefs({ arrange: option })
                setOpen(false)
              }}
            >
              {ARRANGE_LABEL[option]}
            </button>
          ))}
          <div className="arrange-sep" role="separator" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={prefs.showArchived}
            className={prefs.showArchived ? 'on' : undefined}
            onClick={() => setSidebarPrefs({ showArchived: !prefs.showArchived })}
          >
            显示已归档
          </button>
        </div>
      ) : null}
    </div>
  )
}

function CaretIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
      <path d="M2.2 3.6 5 6.4 7.8 3.6" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  )
}

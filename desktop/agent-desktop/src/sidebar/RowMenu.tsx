/**
 * 项目行 / 会话行的右键菜单。
 *
 * 挂到 body 的固定浮层：右键位置打开，贴近窗口边缘时翻到指针另一侧。
 * 支持键盘：打开后焦点落在第一项，↑↓/Home/End 移动，Esc 关闭并把焦点还给
 * 打开它的行；Tab 与点按菜单外关闭。Esc 在捕获阶段拦截，不能穿透成外壳的
 * 「中断」。
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { uiZoom } from '../lib/zoom'
import { UiSlot } from '../plugin/UiSlot'
import { placeMenu, type RowMenuIcon, type RowMenuRequest } from './row-menu'

export function RowMenu({ request, onClose }: { request: RowMenuRequest; onClose: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  // Measure once (items are fixed for this open) and clamp into the window.
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    setPosition(
      placeMenu(
        { x: request.x, y: request.y },
        { width: root.offsetWidth, height: root.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        uiZoom(),
      ),
    )
  }, [request])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
      if (request.fromKeyboard) request.trigger?.focus()
    }
    const onDismiss = () => onClose()
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('scroll', onDismiss, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('scroll', onDismiss, true)
    }
  }, [onClose, request])

  // Focus follows the menu: the pointer stays where it clicked, the keyboard
  // gets a visible first item. This waits for the measured position — a
  // `visibility: hidden` element cannot take focus.
  useLayoutEffect(() => {
    if (!position) return
    rootRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [position])

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    if (buttons.length === 0) return
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      buttons[(current + 1) % buttons.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      buttons[(current - 1 + buttons.length) % buttons.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      buttons[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      buttons[buttons.length - 1]?.focus()
    } else if (event.key === 'Tab') {
      onClose()
    }
  }

  return createPortal(
    <div
      ref={rootRef}
      className="row-menu"
      role="menu"
      aria-label={request.label}
      style={{
        left: position?.left,
        top: position?.top,
        visibility: position ? 'visible' : 'hidden',
      }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={onMenuKeyDown}
    >
      {/* The slot still owns the row's action controls; they now live in the
          menu instead of a hover strip. */}
      <UiSlot id="sidebar.item-actions">
        {request.items.map((entry, index) =>
          entry === 'separator' ? (
            <div key={`sep-${index}`} className="row-menu-sep" role="separator" />
          ) : (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              className={entry.danger ? 'danger' : undefined}
              onClick={() => {
                onClose()
                entry.onSelect()
              }}
            >
              {entry.icon ? <ActionIcon name={entry.icon} /> : null}
              <span>{entry.label}</span>
            </button>
          ),
        )}
      </UiSlot>
    </div>,
    document.body,
  )
}

function ActionIcon({ name }: { name: RowMenuIcon }) {
  return (
    <span className="row-menu-icon" aria-hidden>
      {GLYPHS[name]}
    </span>
  )
}

const GLYPHS: Record<RowMenuIcon, ReactNode> = {
  tree: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    >
      <circle cx="4.4" cy="3.6" r="1.5" />
      <circle cx="4.4" cy="12.4" r="1.5" />
      <circle cx="11.6" cy="8" r="1.5" />
      <path d="M4.4 5.1v5.8" />
      <path d="M5.9 8h4.2" />
    </svg>
  ),
  'new-chat': (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    >
      <path d="M3.2 11.2 3.2 4.2A1.4 1.4 0 0 1 4.6 2.8h6.8A1.4 1.4 0 0 1 12.8 4.2v4.4A1.4 1.4 0 0 1 11.4 10H6.2z" />
      <path d="M8 5.2v3.6M6.2 7h3.6" />
    </svg>
  ),
  rename: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9.8 2.6 13.4 6.2 6.4 13.2 2.8 13.6 3.2 10z" />
      <path d="M8.4 4 12 7.6" />
    </svg>
  ),
  pin: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    >
      <path d="M8.8 2.2 13.8 7.2 11.5 8.4 9.6 13.2 7.4 11 4.8 13.6 2.4 11.2 5 8.6 2.8 6.4 7.6 4.5z" />
    </svg>
  ),
  archive: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <rect x="2" y="2.5" width="12" height="3.2" rx="0.8" />
      <path d="M3.2 5.7V13a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.7" />
      <path d="M6.2 8.4h3.6" />
    </svg>
  ),
  trash: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <path d="M3.2 4.2h9.6M6.2 4.2V3a1 1 0 0 1 1-1h1.6a1 1 0 0 1 1 1v1.2" />
      <path d="M4.4 4.2 5 13a1 1 0 0 0 1 0.9h4a1 1 0 0 0 1-.9l.6-8.8" />
    </svg>
  ),
}

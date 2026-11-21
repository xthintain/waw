/**
 * The floating name behind every icon-only control.
 *
 * A control no longer carries its own words; this puts them back on demand.
 * Hover waits `delayMs` (300ms) so sweeping the pointer across a toolbar does
 * not flash a dozen labels; keyboard focus shows it at once, because a person
 * tabbing to a button cannot see which one they are on otherwise.
 *
 * The bubble is portalled to `document.body` and positioned from the anchor's
 * rect, so `overflow: hidden` sidebars and the node-tree's scroll areas cannot
 * clip it. It never takes pointer events (it can sit over the control it names)
 * and disappears on scroll, resize, click, or when the anchor unmounts.
 */
import {
  cloneElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactElement,
} from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './Icon'

type TipHandlers = {
  onMouseEnter?: (event: MouseEvent<HTMLElement>) => void
  onMouseLeave?: (event: MouseEvent<HTMLElement>) => void
  onFocus?: (event: FocusEvent<HTMLElement>) => void
  onBlur?: (event: FocusEvent<HTMLElement>) => void
  onClick?: (event: MouseEvent<HTMLElement>) => void
}

/** The element `Tip` clones; every caller passes a button or a span. */
export type TipTarget = ReactElement<TipHandlers>

type Anchor = { x: number; y: number; above: boolean }

const GAP = 7
const EDGE = 8
/** Below this the bubble would leave the window; put it under the control. */
const MIN_ROOM_ABOVE = 46

/** One label at a time: a keyboard focus closes the pointer's label and back. */
let activeSetter: ((next: Anchor | null) => void) | null = null

export function Tip({
  label,
  children,
  delayMs = 300,
}: {
  label: string
  children: TipTarget
  delayMs?: number
}) {
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  const hide = useCallback(() => {
    if (activeSetter === setAnchor) activeSetter = null
    setAnchor(null)
  }, [])

  useEffect(() => {
    return () => {
      clearTimer()
      if (activeSetter === setAnchor) activeSetter = null
    }
  }, [clearTimer])

  const place = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return
    const above = rect.top > MIN_ROOM_ABOVE
    if (activeSetter !== null && activeSetter !== setAnchor) activeSetter(null)
    activeSetter = setAnchor
    setAnchor({
      x: rect.left + rect.width / 2,
      y: above ? rect.top - GAP : rect.bottom + GAP,
      above,
    })
  }

  // A tooltip that outlives its anchor points at whatever took its place.
  useEffect(() => {
    if (!anchor) return
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [anchor, hide])

  return (
    <>
      {cloneElement(children, {
        onMouseEnter: (event) => {
          children.props.onMouseEnter?.(event)
          clearTimer()
          const el = event.currentTarget
          timer.current = setTimeout(() => place(el), delayMs)
        },
        onMouseLeave: (event) => {
          children.props.onMouseLeave?.(event)
          clearTimer()
          hide()
        },
        onFocus: (event) => {
          children.props.onFocus?.(event)
          // Mouse clicks focus too; only a keyboard-visible ring earns a label.
          if (event.currentTarget.matches(':focus-visible')) {
            clearTimer()
            place(event.currentTarget)
          }
        },
        onBlur: (event) => {
          children.props.onBlur?.(event)
          clearTimer()
          hide()
        },
        onClick: (event) => {
          children.props.onClick?.(event)
          clearTimer()
          hide()
        },
      })}
      {anchor ? createPortal(<Bubble label={label} anchor={anchor} />, document.body) : null}
    </>
  )
}

/** An icon that only exists to be hovered: no visible box, no text. */
export function TipGlyph({
  label,
  name,
  size = 12,
}: {
  label: string
  name: IconName
  size?: number
}) {
  return (
    <Tip label={label}>
      <span className="ui-tip-glyph">
        <Icon name={name} size={size} />
        <span className="sr-only">{label}</span>
      </span>
    </Tip>
  )
}

function Bubble({ label, anchor }: { label: string; anchor: Anchor }) {
  const ref = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState(anchor.x)

  // Keep the bubble inside the window: a control at the sidebar's edge would
  // otherwise push half the label off-screen.
  useLayoutEffect(() => {
    const width = ref.current?.offsetWidth ?? 0
    const max = window.innerWidth - EDGE - width / 2
    setLeft(Math.min(Math.max(anchor.x, EDGE + width / 2), Math.max(EDGE + width / 2, max)))
  }, [anchor.x, label])

  return (
    <div
      ref={ref}
      className="ui-tip"
      data-above={anchor.above ? 'true' : 'false'}
      role="tooltip"
      style={{ left, top: anchor.y }}
    >
      {label}
    </div>
  )
}

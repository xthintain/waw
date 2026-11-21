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
 *
 * Coordinates: `getBoundingClientRect()` reports screen-ish pixels, but the
 * portal lives inside `documentElement`, which the appearance settings scale
 * with CSS `zoom` (75–150%). `left`/`top` are layout lengths, so they are the
 * rect values divided by that factor — otherwise a label at 90% zoom drifts
 * up and left of the control it names, further the lower the control sits.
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
import { tipAnchor, tipBox, type TipAnchor, type TipBox } from '../../lib/tip-placement'
import { uiZoom } from '../../lib/zoom'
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

/** One label at a time: a keyboard focus closes the pointer's label and back. */
let activeSetter: ((next: TipAnchor | null) => void) | null = null

export function Tip({
  label,
  children,
  delayMs = 300,
}: {
  label: string
  children: TipTarget
  delayMs?: number
}) {
  const [anchor, setAnchor] = useState<TipAnchor | null>(null)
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
    const next = tipAnchor(el.getBoundingClientRect())
    if (!next) return
    if (activeSetter !== null && activeSetter !== setAnchor) activeSetter(null)
    activeSetter = setAnchor
    setAnchor(next)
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

function Bubble({ label, anchor }: { label: string; anchor: TipAnchor }) {
  const ref = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<TipBox | null>(null)

  // Measure once the bubble has its own width, then place it (see
  // `tip-placement.ts` for why the UI zoom matters). Hidden until placed, so a
  // label can never flash in the corner before its position is known.
  useLayoutEffect(() => {
    const width = ref.current?.offsetWidth ?? 0
    setBox(tipBox(anchor, width, window.innerWidth, uiZoom()))
  }, [anchor, label])

  return (
    <div
      ref={ref}
      className="ui-tip"
      data-above={anchor.above ? 'true' : 'false'}
      role="tooltip"
      style={{ left: box?.left, top: box?.top, visibility: box ? undefined : 'hidden' }}
    >
      {label}
    </div>
  )
}

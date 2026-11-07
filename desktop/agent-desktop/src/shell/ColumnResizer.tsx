import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { uiZoom } from '../lib/zoom'

export type ColumnResizerProps = {
  /** Accessible name, e.g. 「调整侧栏宽度」. */
  label: string
  /** Current width in CSS px (unzoomed). */
  width: number
  min: number
  max: number
  /** Double-click / Home / End target. */
  defaultValue: number
  /** Live width while dragging; also used for keyboard steps. */
  onChange: (width: number) => void
  /** Called once on release — where the caller persists. */
  onCommit: (width: number) => void
  /** Dragging to (or below) this width collapses instead of resizing. */
  collapseAt?: number
  onCollapse?: () => void
  /** True when this divider sits on the *right* edge of the thing it sizes. */
  invert?: boolean
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * A vertical divider that resizes the column beside it.
 *
 * Deltas are measured from the gesture's starting width rather than
 * accumulated, and divided by the UI zoom, so the edge stays under the cursor
 * at any zoom and a dropped frame cannot drift the width.
 */
export function ColumnResizer({
  label,
  width,
  min,
  max,
  defaultValue,
  onChange,
  onCommit,
  collapseAt,
  onCollapse,
  invert = false,
}: ColumnResizerProps) {
  const [dragging, setDragging] = useState(false)
  const start = useRef<{ x: number; width: number } | null>(null)
  const latest = useRef(width)
  latest.current = width
  // A collapse threshold sits below `min` on purpose: the column has to shrink
  // past its usable width before the release turns that into "fold it away".
  const floor = collapseAt !== undefined ? Math.min(min, collapseAt) : min

  const finish = useCallback(
    (commit: boolean) => {
      const gesture = start.current
      start.current = null
      setDragging(false)
      if (!gesture) return
      const next = latest.current
      if (commit) {
        if (collapseAt !== undefined && next <= collapseAt && onCollapse) onCollapse()
        else onCommit(next)
      }
    },
    [collapseAt, onCollapse, onCommit],
  )

  useEffect(() => {
    if (!dragging) return
    const onMove = (event: PointerEvent) => {
      const gesture = start.current
      if (!gesture) return
      const zoom = uiZoom()
      const delta = (event.clientX - gesture.x) / zoom
      const next = clamp(gesture.width + (invert ? -delta : delta), floor, max)
      latest.current = next
      onChange(next)
    }
    const onUp = () => finish(true)
    const onCancel = () => finish(false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }, [dragging, finish, invert, max, floor, onChange])

  const begin = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const element = event.currentTarget
    try {
      element.setPointerCapture(event.pointerId)
    } catch {
      /* older WebKit refuses capture for mouse; the window listeners still work */
    }
    start.current = { x: event.clientX, width: latest.current }
    setDragging(true)
  }

  const step = (delta: number) => {
    const next = clamp(latest.current + delta, min, max)
    onChange(next)
    onCommit(next)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const unit = event.shiftKey ? 64 : 16
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      step(invert ? unit : -unit)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      step(invert ? -unit : unit)
    } else if (event.key === 'Home') {
      event.preventDefault()
      step(min - latest.current)
    } else if (event.key === 'End') {
      event.preventDefault()
      step(max - latest.current)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      step(defaultValue - latest.current)
    }
  }

  return (
    <div
      className="column-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      data-dragging={dragging ? '1' : '0'}
      tabIndex={0}
      onPointerDown={begin}
      onDoubleClick={() => {
        onChange(defaultValue)
        onCommit(defaultValue)
      }}
      onKeyDown={onKeyDown}
    />
  )
}

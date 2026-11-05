import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  clampPanelRect,
  defaultPanelRect,
  movePanelRect,
  resizePanelRect,
  type PanelEdge,
  type PanelRect,
  type PanelSize,
  type Viewport,
} from '../../settings/panel-geometry'
import { loadPanelRect, savePanelRect } from '../../settings/panel-rect-store'

export type PanelRectOptions = {
  /** Storage slot to remember geometry in; panels do not share one rect. */
  storageKey?: string
  /** Opening size before the user drags or resizes the panel. */
  size?: PanelSize
}

type Gesture = { mode: 'move' } | { mode: 'resize'; edge: PanelEdge }

/**
 * Root `zoom` (set by apply-appearance for the UI zoom preference) also scales
 * a fixed-position element's coordinates. Pointer deltas arrive in device-ish
 * screen pixels, so dividing by it keeps the panel under the cursor at any zoom.
 */
function zoomFactor(): number {
  if (typeof document === 'undefined') return 1
  const value = Number.parseFloat(getComputedStyle(document.documentElement).zoom)
  return Number.isFinite(value) && value > 0 ? value : 1
}

/**
 * The space the panel lives in is the viewport divided by that same zoom: the
 * root is sized `100/zoom vw` so its children see `innerWidth / zoom` CSS px.
 */
function readViewport(): Viewport {
  if (typeof window === 'undefined') return { width: 1280, height: 800 }
  const zoom = zoomFactor()
  return { width: window.innerWidth / zoom, height: window.innerHeight / zoom }
}

const NO_DRAG = 'button, a, input, select, textarea, [data-no-drag]'

export function usePanelRect(options?: PanelRectOptions) {
  // Read once: callers pass an object literal, which is a new value each render.
  const opts = useRef(options).current
  const storageKey = opts?.storageKey
  const preferred = opts?.size
  const [rect, setRect] = useState<PanelRect>(() =>
    loadPanelRect(readViewport(), storageKey, preferred),
  )
  const [gestureKind, setGestureKind] = useState<'move' | 'resize' | null>(null)
  /** The rect currently on screen — pointerup persists this, not a lagging state read. */
  const latest = useRef(rect)
  const gesture = useRef<Gesture | null>(null)
  const origin = useRef<{ pointerX: number; pointerY: number; rect: PanelRect }>({
    pointerX: 0,
    pointerY: 0,
    rect,
  })

  const apply = useCallback((next: PanelRect) => {
    latest.current = next
    setRect(next)
  }, [])

  useEffect(() => {
    const reclamp = () => {
      apply(clampPanelRect(latest.current, readViewport()))
    }
    window.addEventListener('resize', reclamp)
    // The viewport the panel lives in is `innerWidth / zoom`, and the UI zoom is
    // written onto the root as an inline style. A window resize is not fired for
    // that, so at 150% the panel kept coordinates measured for the old grid and
    // could hang off the edge.
    if (typeof MutationObserver === 'undefined') {
      return () => window.removeEventListener('resize', reclamp)
    }
    const observer = new MutationObserver(reclamp)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    return () => {
      window.removeEventListener('resize', reclamp)
      observer.disconnect()
    }
  }, [apply])

  const start = useCallback(
    (event: ReactPointerEvent<HTMLElement>, nextGesture: Gesture) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      const element = event.currentTarget
      try {
        // Pointer capture keeps the drag alive across the window edge, where
        // WebKitGTK would otherwise stop delivering moves.
        element.setPointerCapture(event.pointerId)
      } catch {
        // Older WebKit builds refuse capture for mouse pointers; window
        // listeners below still cover the normal case.
      }

      gesture.current = nextGesture
      origin.current = {
        pointerX: event.clientX,
        pointerY: event.clientY,
        rect: latest.current,
      }
      setGestureKind(nextGesture.mode)

      const onMove = (moveEvent: PointerEvent) => {
        const current = gesture.current
        if (!current) return
        const zoom = zoomFactor()
        const dx = (moveEvent.clientX - origin.current.pointerX) / zoom
        const dy = (moveEvent.clientY - origin.current.pointerY) / zoom
        const viewport = readViewport()
        // Always derive from the gesture's starting rect: accumulating deltas
        // would drift once a clamp has eaten part of a move.
        apply(
          current.mode === 'move'
            ? movePanelRect(origin.current.rect, dx, dy, viewport)
            : resizePanelRect(origin.current.rect, current.edge, dx, dy, viewport),
        )
      }

      const finish = () => {
        if (!gesture.current) return
        gesture.current = null
        setGestureKind(null)
        try {
          element.releasePointerCapture(event.pointerId)
        } catch {
          // Already released (or never captured).
        }
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        savePanelRect(latest.current, storageKey)
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    },
    [apply],
  )

  const beginMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const target = event.target as HTMLElement | null
      // Buttons and inputs in the header keep their own click behaviour.
      if (target?.closest(NO_DRAG)) return
      start(event, { mode: 'move' })
    },
    [start],
  )

  const beginResize = useCallback(
    (edge: PanelEdge, event: ReactPointerEvent<HTMLElement>) => {
      start(event, { mode: 'resize', edge })
    },
    [start],
  )

  const reset = useCallback(() => {
    const next = defaultPanelRect(readViewport(), preferred)
    apply(next)
    savePanelRect(next, storageKey)
  }, [apply, preferred, storageKey])

  return {
    rect,
    dragging: gestureKind === 'move',
    resizing: gestureKind === 'resize',
    beginMove,
    beginResize,
    reset,
  }
}

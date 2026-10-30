import { useEffect, useState } from 'react'

/** The page-wide UI zoom the appearance settings put on the root element. */
function zoomFactor(): number {
  if (typeof document === 'undefined') return 1
  const value = Number.parseFloat(getComputedStyle(document.documentElement).zoom)
  return Number.isFinite(value) && value > 0 ? value : 1
}

/**
 * Track an element's layout width with `ResizeObserver`.
 *
 * The settings card is user-resizable, so responsive layout inside it cannot
 * key off the window (`@media` never sees the card). Consumers attach `ref` to
 * the container they want measured and compare `width` against their own
 * breakpoint.
 *
 * Measured in UNZOOMED CSS px: `getBoundingClientRect()` reports the box after
 * the root's `zoom`, so at 150% a 600px column read as 900 and never went
 * narrow. `ResizeObserver` reports layout px, which is what the breakpoints
 * mean; the one-off measure divides by the zoom for the same reason.
 */
export function useElementWidth<T extends HTMLElement>(fallback = 960) {
  const [node, setNode] = useState<T | null>(null)
  const [width, setWidth] = useState(fallback)

  useEffect(() => {
    if (!node) return
    const measure = () => setWidth(node.getBoundingClientRect().width / zoomFactor())
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const box = entry.borderBoxSize?.[0]
      setWidth(box ? box.inlineSize : entry.contentRect.width)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])

  return { ref: setNode, width }
}

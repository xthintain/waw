import { useEffect, useState } from 'react'
import { uiZoom } from '../lib/zoom'

function read(): number {
  if (typeof window === 'undefined') return 1280
  return window.innerWidth / uiZoom()
}

/**
 * The window's width in layout pixels.
 *
 * The shell applies UI zoom by shrinking the root box (`100/zoom vw`), so the
 * raw `innerWidth` is not what the grid is laid out in — and zoom changes the
 * root's inline style without firing a `resize`, hence the observer.
 */
export function useViewportWidth(): number {
  const [width, setWidth] = useState(read)

  useEffect(() => {
    const update = () => setWidth(read())
    window.addEventListener('resize', update)
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    update()
    return () => {
      window.removeEventListener('resize', update)
      observer.disconnect()
    }
  }, [])

  return width
}

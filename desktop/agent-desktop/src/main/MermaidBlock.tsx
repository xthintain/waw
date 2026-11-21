/**
 * A ```mermaid fence in the transcript.
 *
 * The diagram is drawn by mermaid on demand (see `lib/mermaid-render.ts`). It
 * follows the shell's light/dark switch: the observer re-renders when
 * `data-theme` changes, so a diagram opened in light mode does not stay pale on
 * a dark wallpaper.
 *
 * Two cases keep the source text instead of a picture:
 *   · while the answer is still streaming — a half-written graph would fail on
 *     every delta and flash an error block;
 *   · when mermaid rejects the source — a diagram that cannot be drawn still
 *     has to be readable.
 */
import { useEffect, useRef, useState } from 'react'
import { currentMermaidTheme, renderMermaidSvg, type MermaidTheme } from '../lib/mermaid-render'

export function MermaidBlock({
  source,
  className,
  streaming,
}: {
  source: string
  className?: string
  streaming?: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const [theme, setTheme] = useState<MermaidTheme>(() => currentMermaidTheme())

  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return
    const root = document.documentElement
    setTheme(currentMermaidTheme(root))
    const observer = new MutationObserver(() => setTheme(currentMermaidTheme(root)))
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (streaming) return
    let cancelled = false
    setFailed(false)
    void renderMermaidSvg(source, theme).then((svg) => {
      if (cancelled) return
      if (!svg) {
        setFailed(true)
        return
      }
      if (host.current) host.current.innerHTML = svg
    })
    return () => {
      cancelled = true
    }
  }, [source, theme, streaming])

  if (streaming || failed) {
    return (
      <pre className={`md-mermaid-source ${className ?? ''}`}>
        <code>{source}</code>
      </pre>
    )
  }

  return (
    <div ref={host} className={`md-mermaid ${className ?? ''}`} role="img" aria-label="流程图" />
  )
}

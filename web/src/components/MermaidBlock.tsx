import { useEffect, useRef, useState } from 'react'

let sequence = 0

/**
 * ```mermaid 围栏的渲染结果。
 *
 * mermaid 体积大，按需 import；渲染失败时退回源码围栏而不是空白——一条画不
 * 出来的图，至少要让读者看到模型原本写了什么。
 *
 * `className` 只由 MarkdownBody 传入：它带着 `language-mermaid`，让外层
 * `<pre>` 认得出这个块已经被接管，不再套一层 pre。
 */
export function MermaidBlock({ source, className }: { source: string; className?: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    void (async () => {
      try {
        const mermaid = (await import('mermaid')).default
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral' })
        sequence += 1
        const { svg } = await mermaid.render(`md-mermaid-${sequence}`, source)
        if (!cancelled && host.current) host.current.innerHTML = svg
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [source])

  if (failed) {
    return (
      <pre className="my-[14px] overflow-x-auto rounded-[11px] bg-[var(--color-panel)] p-3 text-[12.5px] leading-[21px]">
        <code>{source}</code>
      </pre>
    )
  }
  return (
    <div
      ref={host}
      className={`md-mermaid my-[14px] flex justify-center [&_svg]:max-w-full ${className ?? ''}`}
      aria-label="流程图"
    />
  )
}

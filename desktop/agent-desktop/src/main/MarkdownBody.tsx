import { isValidElement, memo, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import rehypeSanitize from 'rehype-sanitize'
import { isMermaidFence } from '../lib/mermaid-render'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown'
import { MermaidBlock } from './MermaidBlock'
import { openMarkdownLink, safeMarkdownHref } from './markdown-links'

const LONG_TEXT_THRESHOLD = 2500
const LONG_PREVIEW_LEN = 1800
/**
 * Streaming re-parse cadence. The buffer notifies ~12×/s; each notify used to
 * run the full remark/sanitize pipeline over the whole growing text — visible
 * jank on long turns in the software-painted WebKitGTK shell. Settled text
 * (streaming off) always renders immediately.
 */
const STREAM_PARSE_INTERVAL_MS = 240

export const MarkdownBody = memo(function MarkdownBody({
  text,
  streaming,
}: {
  text: string
  streaming?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const normalized = normalizeAssistantMarkdown(text)
  const display = streaming ? stabilizeStreamingMarkdown(normalized) : normalized
  // Throttle the expensive pipeline while streaming: re-parse at most once per
  // interval, measured from the last parse (a plain debounce would never fire
  // while deltas keep arriving).
  const [rendered, setRendered] = useState(display)
  const lastParseRef = useRef(0)
  useEffect(() => {
    if (!streaming) {
      lastParseRef.current = 0
      setRendered(display)
      return
    }
    const wait = Math.max(0, lastParseRef.current + STREAM_PARSE_INTERVAL_MS - Date.now())
    const id = window.setTimeout(() => {
      lastParseRef.current = Date.now()
      setRendered(display)
    }, wait)
    return () => window.clearTimeout(id)
  }, [display, streaming])
  const source = streaming ? rendered : display
  const isLong = !streaming && source.length > LONG_TEXT_THRESHOLD
  const renderText = isLong && !expanded ? source.slice(0, LONG_PREVIEW_LEN) : source

  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          code({ className, children, node: _node, ...props }) {
            const isBlock = Boolean(className)
            if (isBlock && isMermaidFence(className)) {
              return (
                <MermaidBlock
                  source={String(children).replace(/\n$/, '')}
                  className={className}
                  streaming={streaming}
                />
              )
            }
            if (!isBlock) {
              return (
                <code className={`md-inline-code ${className ?? ''}`} {...props}>
                  {children}
                </code>
              )
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
            )
          },
          // Mermaid renders a block-level element from the code node; wrapping
          // it in the default <pre> would nest a block in a pre. Detect the
          // class rather than the component identity — react-markdown may wrap
          // or reuse the element.
          pre({ children }) {
            const only = Array.isArray(children) ? children[0] : children
            const childClass = isValidElement(only)
              ? (only.props as { className?: string }).className
              : undefined
            if (isMermaidFence(childClass)) return <>{children}</>
            return <pre>{children}</pre>
          },
          // SEC-109: only http/https/mailto links survive, and a click is
          // always intercepted so the main Tauri webview never navigates away.
          a({ href, children, node: _node, ...props }) {
            const safe = safeMarkdownHref(href)
            if (!safe) {
              return <span className="md-link-blocked">{children}</span>
            }
            return (
              <a
                {...props}
                href={safe}
                title={safe}
                rel="noopener noreferrer nofollow"
                onClick={(event) => {
                  event.preventDefault()
                  openMarkdownLink(safe)
                }}
                onAuxClick={(event) => {
                  event.preventDefault()
                }}
                onMouseDown={(event) => {
                  if (event.button === 1) event.preventDefault()
                }}
              >
                {children}
              </a>
            )
          },
        }}
      >
        {renderText}
      </ReactMarkdown>
      {isLong && !expanded ? (
        <button type="button" className="md-expand" onClick={() => setExpanded(true)}>
          展开全文（{source.length.toLocaleString()} 字符）
        </button>
      ) : null}
    </div>
  )
})

function stabilizeStreamingMarkdown(text: string): string {
  let s = text
  const fences = s.match(/```/g)?.length ?? 0
  if (fences % 2 === 1) s = `${s}\n\`\`\``
  const parts = s.split(/(```[\s\S]*?```)/)
  s = parts
    .map((part) => {
      if (part.startsWith('```')) return part
      const ticks = part.match(/`/g)?.length ?? 0
      if (ticks % 2 === 0) return part
      const idx = part.lastIndexOf('`')
      return part.slice(0, idx) + part.slice(idx + 1)
    })
    .join('')
  return s
}

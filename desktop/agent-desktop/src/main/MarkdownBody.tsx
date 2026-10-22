import { memo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import rehypeSanitize from 'rehype-sanitize'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown'

const LONG_TEXT_THRESHOLD = 2500
const LONG_PREVIEW_LEN = 1800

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
  const isLong = !streaming && display.length > LONG_TEXT_THRESHOLD
  const renderText = isLong && !expanded ? display.slice(0, LONG_PREVIEW_LEN) : display

  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          code({ className, children, ...props }) {
            const isBlock = Boolean(className)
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
        }}
      >
        {renderText}
      </ReactMarkdown>
      {isLong && !expanded ? (
        <button type="button" className="md-expand" onClick={() => setExpanded(true)}>
          展开全文（{display.length.toLocaleString()} 字符）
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

import { lazy, memo, Suspense, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import rehypeSanitize from 'rehype-sanitize'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown'

const LazyCode = lazy(async () => {
  try {
    await Promise.resolve()
    return {
      default: ({ children, className }: { children: ReactNode; className?: string }) => (
        <code className={className}>{children}</code>
      ),
    }
  } catch {
    return {
      default: ({ children, className }: { children: ReactNode; className?: string }) => (
        <code className={className}>{children}</code>
      ),
    }
  }
})

const MD_CLASS =
  'markdown-body max-w-none text-left font-[family-name:var(--font-body)] text-[16px] font-normal leading-[1.75] text-[var(--color-ink)] break-normal ' +
  '[&_p]:my-0 [&_p+p]:mt-3 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 ' +
  '[&_ul]:my-2 [&_ol]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 ' +
  '[&_li]:my-1.5 [&_li]:indent-0 [&_li]:leading-6 [&_li]:[overflow-wrap:break-word] [&_li]:[word-break:normal] ' +
  '[&_h1]:mt-3 [&_h2]:mt-3 [&_h3]:mt-2 [&_h1]:mb-2 [&_h2]:mb-2 [&_h3]:mb-1.5 [&_h1]:text-base [&_h2]:text-base [&_h3]:text-sm [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold ' +
  '[&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[var(--color-ink)] [&_pre]:p-3 [&_pre]:text-[13px] [&_pre]:leading-6 [&_pre]:text-[#f7efe6] ' +
  // 行内 code 样式在 components.code 上设置，避免 break-all 拆词
  '[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-inherit [&_pre_code]:whitespace-pre ' +
  '[&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-[var(--color-line)] [&_td]:border [&_td]:border-[var(--color-line)] [&_th]:bg-[var(--color-panel)] [&_th]:px-2 [&_td]:px-2 ' +
  '[&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--color-line-strong)] [&_blockquote]:pl-3 [&_blockquote]:text-[var(--color-ink-muted)] ' +
  '[&_a]:text-[var(--color-accent)] [&_a]:underline [&_img]:my-2 [&_img]:max-h-64 [&_img]:rounded'

// 超长文本折叠阈值：超过则默认收起，预览前 N 字符，点击展开全量 markdown。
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
    <div className={MD_CLASS}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          code({ className, children, ...props }) {
            const isBlock = Boolean(className)
            if (!isBlock) {
              return (
                <code
                  className={`rounded bg-gray-200/80 px-1 text-[13px] whitespace-nowrap [word-break:keep-all] ${className ?? ''}`}
                  {...props}
                >
                  {children}
                </code>
              )
            }
            return (
              <Suspense
                fallback={
                  <code
                    className={`rounded bg-[var(--color-ink)] px-1 text-[13px] text-[#f7efe6] ${className ?? ''}`}
                  >
                    {children}
                  </code>
                }
              >
                <LazyCode className={className}>{children}</LazyCode>
              </Suspense>
            )
          },
          p({ children }) {
            return <p>{children}</p>
          },
          li({ children }) {
            return <li>{children}</li>
          },
        }}
      >
        {renderText}
      </ReactMarkdown>
      {isLong && !expanded ? (
        <div className="mt-2">
          <button
            type="button"
            className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-1 text-xs text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
            onClick={() => setExpanded(true)}
          >
            展开全文（{display.length.toLocaleString()} 字符）
          </button>
        </div>
      ) : null}
    </div>
  )
})

function stabilizeStreamingMarkdown(text: string): string {
  let s = text
  const fences = s.match(/```/g)?.length ?? 0
  if (fences % 2 === 1) {
    s = `${s}\n\`\`\``
  }
  // 流式中未闭合的单个 `：去掉最后一个孤立开引号，避免后半段正文被标成 code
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

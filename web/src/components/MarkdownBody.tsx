import { lazy, memo, Suspense, isValidElement, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import rehypeSanitize from 'rehype-sanitize'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown'
import { MermaidBlock } from './MermaidBlock'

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

// 正文版式：规格来自 docs 的「② 版式规格」（H2 24/34、H3 18/28、正文 16/27、
// 段距 14、列表项距 8、引用左 4px、表格表头 12/行 14/行高 36、代码 12.5/21）。
// 颜色沿用主题变量，不写死规格里的色值——主题与壁纸插件依赖这些变量。
const MD_CLASS =
  'markdown-body max-w-none text-left font-[family-name:var(--font-body)] text-[16px] font-normal leading-[27px] text-[var(--color-ink)] break-normal ' +
  '[&_p]:my-0 [&_p+p]:mt-[14px] [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 ' +
  '[&_ul]:my-[14px] [&_ol]:my-[14px] [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 ' +
  '[&_li]:my-[4px] [&_li]:indent-0 [&_li]:leading-[27px] [&_li]:[overflow-wrap:break-word] [&_li]:[word-break:normal] ' +
  '[&_h1]:mt-[40px] [&_h2]:mt-[40px] [&_h3]:mt-[16px] [&_h1]:mb-[14px] [&_h2]:mb-[14px] [&_h3]:mb-[10px] ' +
  '[&_h1]:text-[24px] [&_h1]:leading-[34px] [&_h2]:text-[24px] [&_h2]:leading-[34px] [&_h3]:text-[18px] [&_h3]:leading-[28px] ' +
  '[&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold ' +
  '[&_pre]:my-[14px] [&_pre]:overflow-x-auto [&_pre]:rounded-[11px] [&_pre]:bg-[var(--color-ink)] [&_pre]:p-3 [&_pre]:text-[12.5px] [&_pre]:leading-[21px] [&_pre]:text-[#f7efe6] ' +
  // 行内 code 样式在 components.code 上设置，避免 break-all 拆词
  '[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-inherit [&_pre_code]:whitespace-pre ' +
  '[&_table]:my-[14px] [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-[var(--color-line)] [&_td]:border [&_td]:border-[var(--color-line)] [&_th]:bg-[var(--color-panel)] [&_th]:px-[8px] [&_th]:py-[8px] [&_td]:px-[8px] [&_td]:py-[8px] [&_th]:text-left [&_th]:text-[12px] [&_td]:text-[14px] [&_td]:leading-[20px] ' +
  '[&_blockquote]:my-[14px] [&_blockquote]:border-l-4 [&_blockquote]:border-[var(--color-line-strong)] [&_blockquote]:pl-[12px] [&_blockquote]:pr-[16px] [&_blockquote]:text-[16px] [&_blockquote]:leading-[28px] [&_blockquote]:text-[var(--color-ink-muted)] ' +
  '[&_.footnotes]:mt-[14px] [&_.footnotes]:text-[12px] [&_.footnotes]:leading-[18px] [&_.footnotes]:text-[var(--color-ink-muted)] ' +
  '[&_a]:text-[var(--color-accent)] [&_a]:underline [&_img]:my-2 [&_img]:max-h-64 [&_img]:rounded'

/**
 * 导语：有章节（`##`）的长回答，首段是摘要（18/30、次色）。短回复不加，
 * 否则每一句寒暄都会被放大成摘要。
 */
const DOC_LEAD_CLASS =
  '[&>p:first-of-type]:text-[18px] [&>p:first-of-type]:leading-[30px] [&>p:first-of-type]:text-[var(--color-ink-muted)]'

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
  // 有章节的长回答才有「导语」；短回复保持正文规格。
  const hasSections = /^##\s/m.test(display)
  return (
    <div className={hasSections ? `${MD_CLASS} ${DOC_LEAD_CLASS}` : MD_CLASS}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          code({ className, children, ...props }) {
            const isBlock = Boolean(className)
            if (isBlock && className?.includes('language-mermaid')) {
              return (
                <MermaidBlock source={String(children).replace(/\n$/, '')} className={className} />
              )
            }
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
          // Mermaid 由 code 渲染成块级节点；<pre> 不能再包一层，否则是非法嵌套。
          // 认 `language-mermaid` 而不是组件身份：react-markdown 会把 code 的
          // 返回值再包一层，身份比较在 minify/组件复用下不可靠。
          pre({ children }) {
            const only = Array.isArray(children) ? children[0] : children
            const childClass = isValidElement(only)
              ? (only.props as { className?: string }).className
              : undefined
            if (typeof childClass === 'string' && childClass.includes('language-mermaid')) {
              return <>{children}</>
            }
            return <pre>{children}</pre>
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

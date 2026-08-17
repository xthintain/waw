// 视口懒挂载：进入可视区后再渲染重子树（Markdown / 大工具卡），占位保持大致高度避免跳动。
import { useEffect, useRef, useState, type ReactNode } from 'react'

export function LazyViewport({
  children,
  minHeight = 48,
  rootMargin = '200px 0px',
  className,
}: {
  children: ReactNode
  minHeight?: number
  rootMargin?: string
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el || visible) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          io.disconnect()
        }
      },
      { root: null, rootMargin, threshold: 0 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [visible, rootMargin])

  return (
    <div
      ref={ref}
      className={className}
      style={visible ? undefined : { minHeight, contentVisibility: 'auto' as const }}
    >
      {visible ? children : null}
    </div>
  )
}

import type { ReactNode } from 'react'

/** 通用模态框：遮罩点击关闭、标题/副标题、正文滚动、可选 footer。与具体业务无关。 */
export function Modal({
  title,
  subtitle,
  size = 'md',
  onClose,
  footer,
  children,
}: {
  title: string
  subtitle?: string
  size?: 'md' | 'lg'
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}) {
  const width = size === 'lg' ? 'max-w-2xl' : 'max-w-lg'
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-ink)]/45 p-4 backdrop-blur-[3px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal
        aria-labelledby="modal-title"
        className={`flex max-h-[min(720px,92vh)] w-full ${width} flex-col overflow-hidden rounded-2xl border border-[var(--color-line)] bg-white shadow-[var(--shadow-raised)]`}
      >
        <div className="border-b border-[var(--color-line)] px-6 py-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3
                id="modal-title"
                className="text-lg font-semibold tracking-tight text-[var(--color-ink)]"
              >
                {title}
              </h3>
              {subtitle && (
                <p className="mt-1 text-sm leading-relaxed text-[var(--color-ink-muted)]">
                  {subtitle}
                </p>
              )}
            </div>
            <button
              type="button"
              aria-label="关闭"
              className="rounded-lg p-1.5 text-gray-400 transition hover:bg-[var(--color-panel)] hover:text-gray-700"
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {footer && (
          <div className="border-t border-[var(--color-line)] bg-[var(--color-panel)]/90 px-6 py-4">
            {footer}
          </div>
        )}
      </div>
    </div>
  )
}

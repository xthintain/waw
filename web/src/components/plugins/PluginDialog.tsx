import type { ReactNode } from 'react'

interface PluginDialogProps {
  title: string
  onClose: () => void
  children: ReactNode
  /** 默认 lg；工具列表等宽表用 xl */
  size?: 'lg' | 'xl' | 'wide'
}

const SIZE_CLASS = {
  lg: 'max-w-lg',
  xl: 'max-w-3xl',
  wide: 'max-w-5xl',
} as const

export function PluginDialog({ title, onClose, children, size = 'lg' }: PluginDialogProps) {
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
        className={`flex max-h-[90vh] w-full ${SIZE_CLASS[size]} flex-col overflow-hidden rounded-2xl border border-[var(--color-line)] bg-white shadow-[var(--shadow-raised)]`}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-line)] px-5 py-4">
          <h3 className="text-base font-semibold tracking-tight">{title}</h3>
          <button
            type="button"
            aria-label="关闭"
            className="rounded-lg p-1.5 text-gray-400 transition hover:bg-[var(--color-panel)] hover:text-gray-700"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  )
}

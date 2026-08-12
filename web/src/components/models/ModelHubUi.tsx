import type { ReactNode } from 'react'

export const inputClass =
  'w-full rounded-xl border border-gray-200 bg-white px-3.5 py-2.5 text-sm text-gray-900 shadow-sm outline-none transition placeholder:text-gray-400 focus:border-gray-400 focus:ring-2 focus:ring-gray-200/80'

export function SegmentTabs<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: { id: T; label: string }[]
  active: T
  onChange: (id: T) => void
}) {
  return (
    <div className="flex rounded-xl bg-gray-100 p-1">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => onChange(t.id)}
          className={
            active === t.id
              ? 'flex-1 rounded-lg bg-white px-4 py-2.5 text-sm font-medium text-gray-900 shadow-sm'
              : 'flex-1 rounded-lg px-4 py-2.5 text-sm text-gray-600 transition hover:text-gray-900'
          }
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}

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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal
        aria-labelledby="modal-title"
        className={`flex max-h-[min(720px,92vh)] w-full ${width} flex-col overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-2xl`}
      >
        <div className="border-b border-gray-100 px-6 py-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 id="modal-title" className="text-lg font-semibold text-gray-900">
                {title}
              </h3>
              {subtitle && <p className="mt-1 text-sm leading-relaxed text-gray-500">{subtitle}</p>}
            </div>
            <button
              type="button"
              aria-label="关闭"
              className="rounded-lg p-1.5 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700"
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {footer && <div className="border-t border-gray-100 bg-gray-50/90 px-6 py-4">{footer}</div>}
      </div>
    </div>
  )
}

export function Field({
  label,
  hint,
  className,
  children,
}: {
  label: string
  hint?: string
  className?: string
  children: ReactNode
}) {
  return (
    <label className={className ? `block ${className}` : 'block'}>
      <span className="mb-2 block text-sm font-medium text-gray-700">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs leading-relaxed text-gray-400">{hint}</span>}
    </label>
  )
}

export function ActionRow({
  busy,
  disabled,
  confirmLabel = '确认',
  onConfirm,
  onCancel,
}: {
  busy: boolean
  disabled?: boolean
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="flex justify-end gap-3">
      <button
        type="button"
        className="rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 transition hover:bg-gray-50"
        onClick={onCancel}
      >
        取消
      </button>
      <button
        type="button"
        disabled={busy || disabled}
        className="rounded-xl bg-gray-900 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
        onClick={onConfirm}
      >
        {confirmLabel}
      </button>
    </div>
  )
}

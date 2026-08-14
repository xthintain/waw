import type { ReactNode } from 'react'
import {
  AccordionChevron,
  btnDangerClass,
  btnGhostClass,
  btnPrimaryClass,
  fieldClass,
  selectClass,
} from '../ui/chrome'

export { AccordionChevron, btnDangerClass, btnGhostClass, btnPrimaryClass, selectClass }

/** @deprecated 使用 fieldClass；保留别名兼容现有导入 */
export const inputClass = fieldClass
export { fieldClass }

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
    <div className="ui-segment flex w-full">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => onChange(t.id)}
          data-active={active === t.id}
          className="ui-segment-item flex-1 px-4 py-2.5 text-sm"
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
      <span className="mb-2 block text-sm font-medium text-[var(--color-ink)]">{label}</span>
      {children}
      {hint && (
        <span className="mt-1.5 block text-xs leading-relaxed text-[var(--color-ink-muted)]">
          {hint}
        </span>
      )}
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
      <button type="button" className={btnGhostClass + ' px-4 py-2.5 text-sm'} onClick={onCancel}>
        取消
      </button>
      <button
        type="button"
        disabled={busy || disabled}
        className={btnPrimaryClass}
        onClick={onConfirm}
      >
        {confirmLabel}
      </button>
    </div>
  )
}

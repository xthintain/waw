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

/** 模态框本体在 components/ui/Modal（通用组件）；此处保留再导出兼容现有导入。 */
export { Modal } from '../ui/Modal'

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

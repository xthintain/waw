import type { ReactNode } from 'react'

/** 设置行：左侧标签 + 说明，右侧控件。模型页所有表单共用。 */
export function Field({
  label,
  note,
  children,
}: {
  label: string
  note?: string
  children: ReactNode
}) {
  return (
    <div className="settings-row models-field">
      <div className="settings-row-copy">
        <span className="settings-row-label">{label}</span>
        {note ? <span className="settings-row-note">{note}</span> : null}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  )
}

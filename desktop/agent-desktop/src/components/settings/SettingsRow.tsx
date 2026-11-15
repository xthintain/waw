// 设置页通用行件：字段行、分节标题与 app 设置的读写。
import type { ReactNode } from 'react'
import type { SettingsField } from '../../plugin/types'
import type { AppSettings } from '../../settings/app-settings'
import { UiSlot } from '../../plugin/UiSlot'
import { ThemeSelect } from './ThemeSelect'

export type Value = string | boolean

export function readAppValue(app: AppSettings, id: string): Value {
  const value = app[id as keyof AppSettings]
  if (typeof value === 'boolean' || typeof value === 'string') return value
  return ''
}

export function writeAppValue(
  patchApp: (patch: Partial<AppSettings>) => void,
  id: string,
  value: Value,
) {
  patchApp({ [id]: value } as Partial<AppSettings>)
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-section">
      <h3>{title}</h3>
      {children}
    </section>
  )
}

export function FieldRow({
  field,
  value,
  onChange,
}: {
  field: SettingsField
  value: Value | undefined
  onChange: (value: Value) => void
}) {
  return (
    <UiSlot id="settings.field">
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-label">{field.label}</span>
          {field.description ? (
            <span className="settings-row-note">{field.description}</span>
          ) : null}
        </div>
        <div className="settings-row-control">
          {field.kind === 'toggle' ? (
            <button
              type="button"
              role="switch"
              aria-checked={value === true}
              aria-label={field.label}
              className={value === true ? 'switch on' : 'switch'}
              onClick={() => onChange(value !== true)}
            >
              <span />
            </button>
          ) : null}
          {field.kind === 'select' ? (
            <ThemeSelect
              value={typeof value === 'string' ? value : field.default}
              options={field.options}
              ariaLabel={field.label}
              onChange={onChange}
            />
          ) : null}
          {field.kind === 'segmented' ? (
            <div className="segmented" role="group" aria-label={field.label}>
              {field.options.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={value === option.value ? 'on' : undefined}
                  aria-pressed={value === option.value}
                  onClick={() => onChange(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : null}
          {field.kind === 'input' ? (
            <input
              className="theme-field wide"
              type={field.secret ? 'password' : 'text'}
              value={typeof value === 'string' ? value : field.default}
              placeholder={field.placeholder}
              aria-label={field.label}
              onChange={(event) => onChange(event.target.value)}
            />
          ) : null}
        </div>
      </div>
    </UiSlot>
  )
}

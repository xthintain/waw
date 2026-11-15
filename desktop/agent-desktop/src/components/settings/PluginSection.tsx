// 设置 → 插件贡献的分节：字段表单 + 可选自定义渲染。
import { useEffect, useState, type ReactNode } from 'react'
import { readPluginSettings, writePluginSetting } from '../../plugin/registry'
import type { SettingsField, SettingsSectionContribution } from '../../plugin/types'
import { subscribeSettings } from '../../plugin/settings-events'
import { ContributionBoundary } from '../../plugin/UiSlot'
import { FieldRow, Section, type Value } from './SettingsRow'

export function PluginSection({ contribution }: { contribution: SettingsSectionContribution }) {
  const [values, setValues] = useState<Record<string, Value>>(() => valuesOf(contribution))

  // Another window (or the plugin itself via api.settings.set) may change the
  // record while this section is open. Follow it, so the controls never show a
  // snapshot that contradicts the gated UI.
  useEffect(() => {
    const sync = (changed?: string) => {
      if (changed !== undefined && changed !== contribution.pluginId) return
      const stored = readPluginSettings(contribution.pluginId)
      setValues((current) => {
        const next = { ...current }
        let dirty = false
        for (const field of contribution.fields) {
          const value = readFieldValue(field, stored)
          if (!Object.is(next[field.id], value)) {
            next[field.id] = value
            dirty = true
          }
        }
        return dirty ? next : current
      })
    }
    return subscribeSettings(sync)
  }, [contribution])

  return (
    <Section title={contribution.title}>
      {contribution.fields.map((field) => (
        <FieldRow
          key={field.id}
          field={field}
          value={values[field.id]}
          onChange={(value) => {
            setValues((current) => ({ ...current, [field.id]: value }))
            writePluginSetting(contribution.pluginId, field.id, value)
            try {
              field.onChange?.(value)
            } catch {
              // A plugin's reaction must not break the Settings page.
            }
          }}
        />
      ))}
      {contribution.render ? (
        <div className="plugin-settings-extra">
          <ContributionBoundary>
            <PluginNode render={contribution.render} />
          </ContributionBoundary>
        </div>
      ) : null}
    </Section>
  )
}

/** A child component so a throwing plugin panel is caught by the boundary. */
function PluginNode({ render }: { render: () => ReactNode }) {
  return <>{render()}</>
}

function readFieldValue(field: SettingsField, stored: Record<string, unknown>): Value {
  const value = stored[field.id]
  if (field.kind === 'toggle') return typeof value === 'boolean' ? value : field.default
  return typeof value === 'string' ? value : field.default
}

function valuesOf(contribution: SettingsSectionContribution): Record<string, Value> {
  const stored = readPluginSettings(contribution.pluginId)
  const initial: Record<string, Value> = {}
  for (const field of contribution.fields) initial[field.id] = readFieldValue(field, stored)
  return initial
}

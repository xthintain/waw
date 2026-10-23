/**
 * Settings-gated contributions.
 *
 * A plugin often ships a capability it should not switch on by itself: "hide
 * the sidebar", "replace the home page", "use the compact skin". The plugin
 * declares those as normal settings; a contribution then carries a `when`, and
 * the host only applies it while the stored setting says so.
 *
 * Evaluation happens at READ time (slot resolution / CSS composition), so it is
 * correct on first paint — no `onChange` replay is needed — and it follows the
 * setting across reloads and across windows (storage events).
 */
import { getSettingsSections, readPluginSettings } from './registry'

export type UiWhen =
  /** Shorthand: the named setting is truthy. */
  | string
  | {
      /** Setting id inside the plugin's own settings record. */
      setting: string
      /** Applies only when the value is strictly equal. */
      equals?: unknown
      /** Applies only when the value is anything but this. */
      notEquals?: unknown
      /** Applies when the value is one of these (Object.is comparison). */
      oneOf?: readonly unknown[]
      /** Explicitly require truthy/falsy instead of the default truthy check. */
      truthy?: boolean
    }

/** Shape check for the untyped `.mjs` side; a bad gate must not crash a slot. */
export function isValidWhen(when: unknown): when is UiWhen {
  if (typeof when === 'string') return when.length > 0
  if (!when || typeof when !== 'object') return false
  const record = when as Record<string, unknown>
  if (typeof record.setting !== 'string' || record.setting.length === 0) return false
  if ('oneOf' in record && !Array.isArray(record.oneOf)) return false
  return true
}

/** Pure evaluator — the part that is easy to test without a browser. */
export function evaluateWhen(when: UiWhen | undefined, values: Record<string, unknown>): boolean {
  if (when === undefined) return true
  if (typeof when === 'string') return Boolean(values[when])
  if (!when || typeof when !== 'object') return false
  const value = values[when.setting]
  const has = (key: 'equals' | 'notEquals' | 'oneOf' | 'truthy'): boolean =>
    Object.prototype.hasOwnProperty.call(when, key)
  let verdict = true
  if (has('equals')) verdict = verdict && Object.is(value, when.equals)
  if (has('notEquals')) verdict = verdict && !Object.is(value, when.notEquals)
  if (has('oneOf')) {
    if (!Array.isArray(when.oneOf)) return false
    verdict = verdict && when.oneOf.some((candidate) => Object.is(value, candidate))
  }
  if (has('truthy')) verdict = verdict && Boolean(value) === when.truthy
  // No explicit comparison means "truthy", the common case for a toggle.
  if (!has('equals') && !has('notEquals') && !has('oneOf') && !has('truthy')) {
    verdict = Boolean(value)
  }
  return verdict
}

/**
 * A setting's value as the settings page presents it: a never-written field
 * shows its declared default. Gates must agree with that, or a default-on
 * toggle would render "on" while its contribution stays inactive.
 */
function valuesFor(pluginId: string): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const section of getSettingsSections()) {
    if (section.pluginId !== pluginId) continue
    for (const field of section.fields) values[field.id] = field.default
  }
  return { ...values, ...readPluginSettings(pluginId) }
}

/** Does this plugin's stored settings allow the contribution right now? */
export function whenPasses(pluginId: string, when: UiWhen | undefined): boolean {
  if (when === undefined) return true
  return evaluateWhen(when, valuesFor(pluginId))
}

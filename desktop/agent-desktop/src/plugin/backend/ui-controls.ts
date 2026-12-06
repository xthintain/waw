/**
 * Per-plugin handles for the two browser-only extension points.
 *
 * A handle is bound to the plugin's id, so every contribution can be attributed
 * and removed as a whole when the plugin is disabled/reloaded. Neither handle
 * holds state of its own; the registries do.
 */
import type { ReactNode } from 'react'
import { cssRegistry } from '../css-registry'
import type { UiWhen } from '../gates'
import { readPluginSettings, writePluginSetting } from '../registry'
import { subscribeSettings } from '../settings-events'
import {
  registerUiContribution,
  type UiContributionKind,
  type UiContributionOptions,
} from '../ui-registry'
import { UI_SLOT_IDS } from '../ui-slots'

export interface PluginSettingsHandle {
  /** One stored value, or undefined when the user never set it. */
  get<T = unknown>(fieldId: string): T | undefined
  /** The whole record (a fresh object; safe to read but not to mutate). */
  all(): Record<string, unknown>
  /** Persist one value; fires the same change signal Settings uses. */
  set(fieldId: string, value: unknown): void
  /** Called with the new record after any change, in any window. */
  subscribe(listener: (values: Record<string, unknown>) => void): () => void
}

export type UiRender = (ctx: { id: string; children: ReactNode }) => ReactNode

export interface PluginUiControl {
  /** Every target a plugin may address. */
  slots(): readonly string[]
  replace(target: string, render: UiRender, options?: UiContributionOptions): () => void
  before(target: string, render: UiRender, options?: UiContributionOptions): () => void
  after(target: string, render: UiRender, options?: UiContributionOptions): () => void
  wrap(target: string, render: UiRender, options?: UiContributionOptions): () => void
  hide(target: string, options?: UiContributionOptions): () => void
}

export interface PluginCssOptions {
  /** Apply only while the plugin's own setting satisfies this. */
  when?: UiWhen
}

export interface PluginCssControl {
  /** Append a stylesheet; the returned function removes exactly those rules. */
  add(css: string, options?: PluginCssOptions): () => void
  /** Upsert one named stylesheet for this plugin (later calls replace it). */
  set(key: string, css: string, options?: PluginCssOptions): void
  /** Remove one key, or every stylesheet this plugin owns. */
  remove(key?: string): void
  /** Set CSS custom properties on `:root` (tracked like any stylesheet). */
  tokens(vars: Record<string, string>, options?: PluginCssOptions): void
}

export function createPluginUiControl(pluginId: string): PluginUiControl {
  const register =
    (kind: UiContributionKind) =>
    (target: string, render: UiRender, options?: UiContributionOptions) =>
      registerUiContribution({
        id: target,
        pluginId,
        kind,
        ...(options?.order !== undefined ? { order: options.order } : {}),
        ...(options?.when !== undefined ? { when: options.when } : {}),
        render,
      })

  return {
    slots: () => UI_SLOT_IDS,
    replace: register('replace'),
    before: register('before'),
    after: register('after'),
    wrap: register('wrap'),
    hide: (target, options) =>
      registerUiContribution({
        id: target,
        pluginId,
        kind: 'hide',
        ...(options?.order !== undefined ? { order: options.order } : {}),
        ...(options?.when !== undefined ? { when: options.when } : {}),
      }),
  }
}

export function createPluginCssControl(pluginId: string): PluginCssControl {
  return {
    add: (css, options) => cssRegistry.add(pluginId, css, options?.when),
    set: (key, css, options) => cssRegistry.set(pluginId, key, css, options?.when),
    remove: (key) => cssRegistry.remove(pluginId, key),
    tokens: (vars, options) => cssRegistry.tokens(pluginId, vars, options?.when),
  }
}

/** Live `api.settings.subscribe` registrations, so unload can drop them. */
const settingsSubscriptions = new Map<string, Set<() => void>>()

export function createPluginSettingsHandle(pluginId: string): PluginSettingsHandle {
  return {
    get: <T = unknown>(fieldId: string) => readPluginSettings(pluginId)[fieldId] as T | undefined,
    all: () => readPluginSettings(pluginId),
    set: (fieldId, value) => writePluginSetting(pluginId, fieldId, value),
    subscribe: (listener) => {
      const dispose = subscribeSettings((changed) => {
        if (changed !== undefined && changed !== pluginId) return
        listener(readPluginSettings(pluginId))
      })
      let owned = settingsSubscriptions.get(pluginId)
      if (!owned) {
        owned = new Set()
        settingsSubscriptions.set(pluginId, owned)
      }
      owned.add(dispose)
      return () => {
        dispose()
        owned.delete(dispose)
        if (owned.size === 0) settingsSubscriptions.delete(pluginId)
      }
    },
  }
}

/** Drop every subscription a disabled/reloaded plugin left behind. */
export function removePluginSettingsSubscriptions(pluginId: string): void {
  const owned = settingsSubscriptions.get(pluginId)
  if (!owned) return
  for (const dispose of [...owned]) dispose()
  settingsSubscriptions.delete(pluginId)
}

import type { ComponentType } from 'react'
import type {
  BackgroundImage,
  BackgroundSelection,
  DesktopPlugin,
  PluginId,
  SlashContribution,
} from './types'
import { isBuiltinSlashName } from '../slash/registry'
import { notifySettingsChanged } from './settings-events'

export type PluginCommand = {
  id: string
  label: string
  group: string
  keys: string | null
  enabled: () => boolean
  run: () => void | Promise<void>
}

export type RegisteredBackground = BackgroundImage & {
  pluginId: PluginId
  pluginName: string
}

/**
 * Background URLs are CSS `url()` values, so the check is per scheme: `data:`
 * must be an image (a `data:text/html` URL has no business on a background
 * layer), and control characters are rejected because they can terminate or
 * mangle the CSS token instead of being displayed.
 *
 * A site-relative path (`/wallpapers/x.jpg`) is allowed because the built-in
 * photo wallpapers ship in `public/`: rejecting it silently dropped them from
 * the gallery. Protocol-relative `//host/x` is NOT — that names another origin.
 */
function isAllowedBackgroundUrl(url: string): boolean {
  if (!url || url !== url.trim()) return false
  for (const char of url) {
    const code = char.charCodeAt(0)
    if (code < 0x20 || code === 0x7f) return false
  }
  if (/^data:/i.test(url)) return /^data:image\//i.test(url)
  if (url.startsWith('/')) return !url.startsWith('//') && !url.startsWith('/\\')
  return /^(https:|blob:)/i.test(url)
}

let plugins: DesktopPlugin[] = []
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function registerPlugin(plugin: DesktopPlugin): () => void {
  if (plugins.some((item) => item.id === plugin.id)) {
    // eslint-disable-next-line no-console -- 契约：dev 下 console.error 提示插件作者
    console.error(`[plugin] 重复注册，已忽略：${plugin.id}`)
    return () => {}
  }
  plugins = [...plugins, plugin]
  emit()
  return () => {
    plugins = plugins.filter((item) => item !== plugin)
    emit()
  }
}

/**
 * Replace-or-insert a plugin's contributions.
 *
 * The loader-backed path (backend/extras.ts): a plugin's contributions arrive
 * incrementally as its factory runs, so each contribution updates the one
 * accumulated entry for that plugin rather than registering a new one.
 */
export function upsertPlugin(plugin: DesktopPlugin): void {
  const current = plugins.find((item) => item.id === plugin.id)
  // Field-wise merge: the extras API accumulates contributions incrementally,
  // and the loader registers `export const slash` after the factory returns.
  // A whole-object replace at that moment would drop whichever half was not in
  // the latest call.
  const merged: DesktopPlugin = current
    ? {
        ...current,
        ...plugin,
        backgrounds: plugin.backgrounds ?? current.backgrounds,
        commands: plugin.commands ?? current.commands,
        slash: plugin.slash ?? current.slash,
        settingsSections: plugin.settingsSections ?? current.settingsSections,
        panes: plugin.panes ?? current.panes,
        surfaces: plugin.surfaces ?? current.surfaces,
      }
    : plugin
  plugins = current
    ? plugins.map((item) => (item.id === plugin.id ? merged : item))
    : [...plugins, merged]
  emit()
}

/** Remove a plugin's contributions (loader disable/reload/unload). Idempotent. */
export function removePlugin(id: PluginId): void {
  const next = plugins.filter((item) => item.id !== id)
  if (next.length === plugins.length) return
  plugins = next
  emit()
}

export function subscribePlugins(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getPlugins(): DesktopPlugin[] {
  return plugins
}

export function getBackgroundImages(list: DesktopPlugin[] = plugins): RegisteredBackground[] {
  return list.flatMap((plugin) =>
    (plugin.backgrounds?.images ?? [])
      .filter((image) => {
        if (isAllowedBackgroundUrl(image.url)) return true
        // eslint-disable-next-line no-console -- 契约：dev 下 console.error 提示插件作者
        console.error(
          `[plugin] 背景 url 不在白名单（https/blob/data:image 或站内相对路径）：${image.url.slice(0, 80)}`,
        )
        return false
      })
      .map((image) => ({ ...image, pluginId: plugin.id, pluginName: plugin.name })),
  )
}

export type PluginSlash = {
  pluginId: PluginId
  name: string
  description: string
  usage: string
  argsRequired: boolean
  run: (args: string) => void | string | Promise<void | string>
}

/** Slash commands plugins registered. Builtins and duplicate names are skipped. */
export function getPluginSlashCommands(list: DesktopPlugin[] = plugins): PluginSlash[] {
  const taken = new Set<string>()
  const out: PluginSlash[] = []
  for (const plugin of list) {
    for (const command of plugin.slash ?? []) {
      const name = command.name.toLowerCase()
      if (isBuiltinSlashName(name) || taken.has(name)) continue
      taken.add(name)
      out.push({
        pluginId: plugin.id,
        name,
        description: command.description,
        usage: command.usage ?? `/${name}`,
        argsRequired: command.argsRequired ?? false,
        run: command.run,
      })
    }
  }
  return out
}

export function findPluginSlash(list: DesktopPlugin[], name: string): PluginSlash | undefined {
  const lower = name.toLowerCase()
  return getPluginSlashCommands(list).find((command) => command.name === lower)
}

/** Replace one plugin's slash list. Used by the startup scan and `slash::scan`. */
export function setPluginSlash(pluginId: PluginId, commands: SlashContribution[]): void {
  const slash = commands.map((command) => ({ ...command, name: command.name.toLowerCase() }))
  const current = plugins.find((item) => item.id === pluginId)
  if (!current) {
    if (slash.length === 0) return
    upsertPlugin({ id: pluginId, name: pluginId, slash })
    return
  }
  upsertPlugin({ ...current, slash })
}

export function getPluginCommands(list: DesktopPlugin[] = plugins): PluginCommand[] {
  return list.flatMap((plugin) =>
    (plugin.commands ?? []).map((command) => ({
      id: command.id,
      label: command.label,
      group: command.group ?? '插件',
      keys: command.keys ?? null,
      enabled: command.enabled ?? (() => true),
      run: command.run,
    })),
  )
}

export function resolveBackground(
  selection: BackgroundSelection | null,
  images: RegisteredBackground[] = getBackgroundImages(),
): RegisteredBackground | null {
  if (!selection) return null
  return (
    images.find(
      (image) => image.pluginId === selection.pluginId && image.id === selection.imageId,
    ) ?? null
  )
}

export function getSettingsSections(list: DesktopPlugin[] = plugins) {
  return list.flatMap((plugin) => plugin.settingsSections ?? [])
}

export type RegisteredPane = {
  /** Namespaced as `pane:<pluginId>:<id>`; safe as a persisted tab value. */
  id: string
  pluginId: PluginId
  pluginName: string
  label: string
  component: ComponentType
  dock: boolean
  icon: string | null
  order: number
}

export type RegisteredSurface = {
  /** Namespaced as `plugin:<pluginId>:<id>`; safe as a stage surface id. */
  id: string
  pluginId: PluginId
  pluginName: string
  label: string
  component: ComponentType
  order: number
}

/** Right-rail tabs from every plugin, namespaced so ids cannot collide. */
export function getPluginPanes(list: DesktopPlugin[] = plugins): RegisteredPane[] {
  const seen = new Set<string>()
  const out: RegisteredPane[] = []
  for (const plugin of list) {
    for (const pane of plugin.panes ?? []) {
      const id = `pane:${plugin.id}:${pane.id}`
      if (seen.has(id)) continue
      seen.add(id)
      out.push({
        id,
        pluginId: plugin.id,
        pluginName: plugin.name,
        label: pane.label,
        component: pane.component,
        dock: pane.dock ?? false,
        icon: pane.icon ?? null,
        order: pane.order ?? 0,
      })
    }
  }
  return out.sort((a, b) => a.order - b.order)
}

/** Focus-stage tabs from every plugin, namespaced by plugin id. */
export function getPluginSurfaces(list: DesktopPlugin[] = plugins): RegisteredSurface[] {
  const seen = new Set<string>()
  const out: RegisteredSurface[] = []
  for (const plugin of list) {
    for (const surface of plugin.surfaces ?? []) {
      const id = `plugin:${plugin.id}:${surface.id}`
      if (seen.has(id)) continue
      seen.add(id)
      out.push({
        id,
        pluginId: plugin.id,
        pluginName: plugin.name,
        label: surface.label,
        component: surface.component,
        order: surface.order ?? 0,
      })
    }
  }
  return out.sort((a, b) => a.order - b.order)
}

const STORE_PREFIX = 'waw:plugin:settings:'

/**
 * Values that could not be persisted (quota, privacy mode). They live for this
 * page load, so reads/gates still agree with what the user just chose.
 */
const volatileSettings = new Map<PluginId, Record<string, unknown>>()

export function readPluginSettings(pluginId: PluginId): Record<string, unknown> {
  let base: Record<string, unknown> = {}
  try {
    const raw = localStorage.getItem(`${STORE_PREFIX}${pluginId}`)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') base = parsed as Record<string, unknown>
    }
  } catch {
    /* corrupt or unavailable: fall through to the volatile layer */
  }
  const volatile = volatileSettings.get(pluginId)
  return volatile ? { ...base, ...volatile } : base
}

export function writePluginSetting(pluginId: PluginId, fieldId: string, value: unknown) {
  const next = { ...readPluginSettings(pluginId), [fieldId]: value }
  try {
    localStorage.setItem(`${STORE_PREFIX}${pluginId}`, JSON.stringify(next))
    // The record is durable now; the overlay would only shadow it.
    volatileSettings.delete(pluginId)
  } catch {
    // 存储不可用（隐私模式/配额满）：值在当前会话内仍然生效
    volatileSettings.set(pluginId, next)
  }
  // Gated UI must react to the user's intent whether or not it persisted.
  notifySettingsChanged(pluginId)
}

import type {
  BackgroundImage,
  BackgroundSelection,
  DesktopPlugin,
  PluginId,
  SlashContribution,
} from './types'
import { isBuiltinSlashName } from '../slash/registry'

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

const ALLOWED_SCHEME = /^(https:|data:|blob:)/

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
  const exists = plugins.some((item) => item.id === plugin.id)
  plugins = exists
    ? plugins.map((item) => (item.id === plugin.id ? plugin : item))
    : [...plugins, plugin]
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
        if (ALLOWED_SCHEME.test(image.url)) return true
        // eslint-disable-next-line no-console -- 契约：dev 下 console.error 提示插件作者
        console.error(`[plugin] 背景 url 不在白名单（https/data/blob）：${image.url}`)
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

const STORE_PREFIX = 'waw:plugin:settings:'

export function readPluginSettings(pluginId: PluginId): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(`${STORE_PREFIX}${pluginId}`)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function writePluginSetting(pluginId: PluginId, fieldId: string, value: unknown) {
  const next = { ...readPluginSettings(pluginId), [fieldId]: value }
  try {
    localStorage.setItem(`${STORE_PREFIX}${pluginId}`, JSON.stringify(next))
  } catch {
    // 存储不可用（隐私模式等）：值只在当前会话内生效
  }
}

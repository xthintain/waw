import type { ReactNode } from 'react'

export type PluginId = string

export type FieldOption = {
  value: string
  label: string
}

export type SettingsField =
  | { kind: 'toggle'; id: string; label: string; description?: string; default: boolean }
  | {
      kind: 'select'
      id: string
      label: string
      description?: string
      options: FieldOption[]
      default: string
    }
  | {
      kind: 'segmented'
      id: string
      label: string
      description?: string
      options: FieldOption[]
      default: string
    }
  | {
      kind: 'input'
      id: string
      label: string
      description?: string
      placeholder?: string
      secret?: boolean
      default: string
    }

export type SettingsSectionContribution = {
  pluginId: PluginId
  title: string
  fields: SettingsField[]
  /**
   * Optional custom panel below declarative fields (e.g. Remote Agent SSH form).
   * Plugins own this UI — the host only mounts it.
   */
  render?: () => ReactNode
}

export type BackgroundImage = {
  id: string
  label: string
  url: string
  fit?: 'cover' | 'contain' | 'tile'
}

export type BackgroundContribution = {
  pluginId: PluginId
  images: BackgroundImage[]
}

export type Scrim = 'weak' | 'mid' | 'strong'

export type BackgroundSelection = {
  pluginId: PluginId
  imageId: string
  scrim: Scrim
}

export type CommandContribution = {
  id: string
  label: string
  group?: string
  keys?: string
  enabled?: () => boolean
  run: () => void | Promise<void>
}

/**
 * A `/name` the plugin adds to the composer palette.
 * Builtins keep the name if they clash. `run` may return a short reply string.
 */
export type SlashContribution = {
  name: string
  description: string
  usage?: string
  argsRequired?: boolean
  argPlaceholder?: string
  run: (args: string) => void | string | Promise<void | string>
}

export type DesktopPlugin = {
  id: PluginId
  name: string
  backgrounds?: BackgroundContribution
  commands?: CommandContribution[]
  slash?: SlashContribution[]
  settingsSections?: SettingsSectionContribution[]
}

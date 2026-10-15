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

export type DesktopPlugin = {
  id: PluginId
  name: string
  backgrounds?: BackgroundContribution
  commands?: CommandContribution[]
  settingsSections?: SettingsSectionContribution[]
}

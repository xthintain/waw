import type { ComponentType, ReactNode } from 'react'

export type PluginId = string

export type FieldOption = {
  value: string
  label: string
  /** Optional heading above this option in the dropdown. */
  group?: string
}

type FieldBase = {
  id: string
  label: string
  description?: string
  /**
   * Called after the value is persisted. Lets a plugin react immediately
   * (reschedule a rotation, re-apply a wallpaper) instead of polling storage.
   */
  onChange?: (value: unknown) => void
}

export type SettingsField =
  | (FieldBase & { kind: 'toggle'; default: boolean })
  | (FieldBase & { kind: 'select'; options: FieldOption[]; default: string })
  | (FieldBase & { kind: 'segmented'; options: FieldOption[]; default: string })
  | (FieldBase & {
      kind: 'input'
      placeholder?: string
      secret?: boolean
      default: string
    })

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

export type BackgroundFit = 'cover' | 'contain' | 'tile'

/**
 * Optional motion for a wallpaper. The renderer applies a slow CSS transform
 * and disables it under `prefers-reduced-motion`.
 */
export type BackgroundMotion = 'none' | 'drift' | 'zoom'

export type BackgroundImage = {
  id: string
  label: string
  url: string
  /**
   * Optional small version for gallery grids. Rendering full-size data URLs as
   * thumbnails decodes a bitmap per card; a preview keeps that bounded.
   */
  previewUrl?: string
  fit?: BackgroundFit
  /** Defaults to none. A selection may override it. */
  motion?: BackgroundMotion
  /** CSS background-position (defaults to center). */
  position?: string
  /**
   * Tile edge when `fit: 'tile'` (CSS length, e.g. `640px`). Defaults are set
   * by the renderer so a 1600×1000 source does not fill the pane in one copy.
   */
  tileSize?: string
  /**
   * Optional provenance for grouped galleries (e.g. a wallpaper's tone). The
   * renderer ignores it; a plugin's own UI may group by it.
   */
  tone?: string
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
  /**
   * Per-selection overrides. A wallpaper plugin sets these from its own
   * settings; the generic Settings dropdown leaves them unset and the image's
   * defaults apply.
   */
  fit?: BackgroundFit
  motion?: BackgroundMotion
  /** CSS background-position override (validated by normalizeBackground). */
  position?: string
  /** Wallpaper image opacity override in [0.05, 1] (defaults to 1). */
  opacity?: number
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

/**
 * A pane a plugin adds to the standard-mode right rail. `dock: true` puts an
 * entry in the mode dock; the pane itself is a tab beside 设计树 / 任务与汇报.
 */
export type PaneContribution = {
  id: string
  label: string
  component: ComponentType
  dock?: boolean
  /** Icon name from the shell set; unknown names fall back to the globe. */
  icon?: string
  /** Lower comes first; ties keep registration order. */
  order?: number
}

/** A pane a plugin adds to the focus-mode stage's tab strip. */
export type SurfaceContribution = {
  id: string
  label: string
  component: ComponentType
  order?: number
}

export type DesktopPlugin = {
  id: PluginId
  name: string
  backgrounds?: BackgroundContribution
  commands?: CommandContribution[]
  slash?: SlashContribution[]
  settingsSections?: SettingsSectionContribution[]
  panes?: PaneContribution[]
  surfaces?: SurfaceContribution[]
}

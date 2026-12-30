/**
 * The desktop's contribution points — the extra API surface a loader-backed
 * plugin gets on top of the unchanged TUI contract.
 *
 * Per the interface rule for this port: the backend (loader / host / api) is a
 * faithful copy of the TUI's, and every adaptation lives HERE, on the frontend
 * side. A plugin factory receives the TUI `PluginApi` (name / ui / mount /
 * status / unmount / servers / addServer / tools / modules) plus these:
 *
 *   api.backgrounds.add(images)      → chat-page background images
 *   api.backgrounds.current()        → the live selection (null = default)
 *   api.backgrounds.set(selection)   → apply / clear a selection
 *   api.command(spec)                → a palette entry + optional keybinding
 *   api.slash(spec)                  → a `/name` in the composer (builtins win clashes)
 *   api.settingsSection(section)     → settings section (fields + optional render)
 *
 * Contributions accumulate per plugin and upsert into the frontend registry
 * (`plugin/registry.ts`), which the palette / settings / background layer
 * already consume. Unloading the plugin removes them again (loader calls
 * `removeExtras`).
 */
import { isBuiltinSlashName } from '../../slash/registry'
import { logPlugin } from '../plugin-log-store'
import { getPlugins, removePlugin, upsertPlugin } from '../registry'
import type {
  BackgroundImage,
  BackgroundSelection,
  CommandContribution,
  DesktopPlugin,
  PluginId,
  SettingsSectionContribution,
  SlashContribution,
} from '../types'

export interface DesktopExtras {
  /** Background images, plus the live selection behind them. */
  backgrounds: {
    /**
     * Add or update images by `id`. Re-adding an id replaces that image — a
     * plugin that regenerates its art does not accumulate stale copies.
     */
    add(images: BackgroundImage[]): void
    /** Remove one image; clears the selection if it was showing. */
    remove(imageId: string): void
    current(): BackgroundSelection | null
    set(selection: BackgroundSelection | null): void
  }
  /** Contribute a command: palette entry, optional keybinding. */
  command(command: CommandContribution): void
  /**
   * Register a composer slash command. Ignored when the name is invalid or
   * already taken by a builtin (`/new`, `/help`, …).
   */
  slash(command: SlashContribution): void
  /** Contribute a settings section (fields and/or custom render owned by the plugin). */
  settingsSection(section: Omit<SettingsSectionContribution, 'pluginId'>): void
}

/** What the host app hands the extras builder (store-backed controls). */
export interface ExtrasHost {
  getBackground(): BackgroundSelection | null
  setBackground(background: BackgroundSelection | null): void
}

/**
 * Build the contribution API for one plugin.
 *
 * Each call mutates ONE accumulated DesktopPlugin for `pluginId` and upserts
 * it — incremental contributions during the factory run are the normal case.
 */
export function createDesktopExtras(pluginId: PluginId, host: ExtrasHost): DesktopExtras {
  const accumulated: DesktopPlugin = {
    id: pluginId,
    name: pluginId,
  }

  const commit = () => upsertPlugin(accumulated)

  return {
    backgrounds: {
      add(images) {
        const current = accumulated.backgrounds?.images ?? []
        const incoming = new Map(images.map((image) => [image.id, image]))
        accumulated.backgrounds = {
          pluginId,
          images: [...current.filter((image) => !incoming.has(image.id)), ...images],
        }
        commit()
        logPlugin({
          level: 'info',
          stage: 'extras',
          plugin: pluginId,
          message: `注册壁纸资源 (${images.length} 张)`,
          detail: JSON.stringify({
            ids: images.map((image) => image.id),
            total: accumulated.backgrounds.images.length,
          }),
        })
      },
      remove(imageId) {
        const current = accumulated.backgrounds?.images ?? []
        accumulated.backgrounds = {
          pluginId,
          images: current.filter((image) => image.id !== imageId),
        }
        commit()
        // A removed image must not stay on screen as a broken layer.
        const selected = host.getBackground()
        const cleared = Boolean(
          selected && selected.pluginId === pluginId && selected.imageId === imageId,
        )
        if (cleared) {
          host.setBackground(null)
        }
        logPlugin({
          level: 'info',
          stage: 'extras',
          plugin: pluginId,
          message: `移除壁纸资源: ${imageId}`,
          detail: cleared ? '已清除当前选中壁纸' : '未影响当前选中壁纸',
        })
      },
      current: () => host.getBackground(),
      set: (selection) => host.setBackground(selection),
    },
    command(command) {
      accumulated.commands = [...(accumulated.commands ?? []), command]
      commit()
      logPlugin({
        level: 'debug',
        stage: 'extras',
        plugin: pluginId,
        message: `注册命令: ${command.id}`,
        detail: command.label,
      })
    },
    slash(command) {
      const name = command.name.trim().toLowerCase()
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) {
        logPlugin({
          level: 'warn',
          stage: 'extras',
          plugin: pluginId,
          message: `slash 名称无效，未注册：${command.name}`,
        })
        return
      }
      if (isBuiltinSlashName(name)) {
        logPlugin({
          level: 'warn',
          stage: 'extras',
          plugin: pluginId,
          message: `/${name} 与内置斜杠冲突，未注册`,
        })
        return
      }
      if ((accumulated.slash ?? []).some((item) => item.name === name)) {
        logPlugin({
          level: 'debug',
          stage: 'extras',
          plugin: pluginId,
          message: `/${name} 重复注册，已跳过`,
        })
        return
      }
      const taken = getPlugins().some(
        (plugin) => plugin.id !== pluginId && plugin.slash?.some((item) => item.name === name),
      )
      if (taken) {
        logPlugin({
          level: 'warn',
          stage: 'extras',
          plugin: pluginId,
          message: `/${name} 已被其他插件注册，未注册`,
        })
        return
      }
      accumulated.slash = [...(accumulated.slash ?? []), { ...command, name }]
      commit()
      logPlugin({
        level: 'info',
        stage: 'extras',
        plugin: pluginId,
        message: `注册斜杠命令 /${name}`,
      })
    },
    settingsSection(section) {
      accumulated.settingsSections = [
        ...(accumulated.settingsSections ?? []),
        { ...section, pluginId },
      ]
      commit()
      logPlugin({
        level: 'debug',
        stage: 'extras',
        plugin: pluginId,
        message: `注册设置分区: ${section.title}`,
        detail: JSON.stringify({
          fieldCount: section.fields.length,
          fieldIds: section.fields.map((field) => field.id),
          hasCustomRender: Boolean(section.render),
        }),
      })
    },
  }
}

/** Take back one plugin's contributions (loader dropSurfaces → removeExtras). */
export function removeDesktopExtras(pluginId: PluginId): void {
  removePlugin(pluginId)
}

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
 *   api.settingsSection(section)     → a settings page section (declarative fields)
 *
 * Contributions accumulate per plugin and upsert into the frontend registry
 * (`plugin/registry.ts`), which the palette / settings / background layer
 * already consume. Unloading the plugin removes them again (loader calls
 * `removeExtras`).
 */
import { removePlugin, upsertPlugin } from '../registry'
import type {
  BackgroundImage,
  BackgroundSelection,
  CommandContribution,
  DesktopPlugin,
  PluginId,
  SettingsSectionContribution,
} from '../types'

export interface DesktopExtras {
  /** Background images, plus the live selection behind them. */
  backgrounds: {
    add(images: BackgroundImage[]): void
    current(): BackgroundSelection | null
    set(selection: BackgroundSelection | null): void
  }
  /** Contribute a command: palette entry, optional keybinding. */
  command(command: CommandContribution): void
  /** Contribute a settings page section (declarative fields, rendered generically). */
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
        accumulated.backgrounds = {
          pluginId,
          images: [...(accumulated.backgrounds?.images ?? []), ...images],
        }
        commit()
      },
      current: () => host.getBackground(),
      set: (selection) => host.setBackground(selection),
    },
    command(command) {
      accumulated.commands = [...(accumulated.commands ?? []), command]
      commit()
    },
    settingsSection(section) {
      accumulated.settingsSections = [
        ...(accumulated.settingsSections ?? []),
        { ...section, pluginId },
      ]
      commit()
    },
  }
}

/** Take back one plugin's contributions (loader dropSurfaces → removeExtras). */
export function removeDesktopExtras(pluginId: PluginId): void {
  removePlugin(pluginId)
}

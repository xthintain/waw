import { useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  closeWorkshop,
  getHolographicUi,
  getHolographicUiVersion,
  openPluginSettings,
  setCapabilitiesTab,
  subscribeHolographicUi,
  type CapabilitiesTab,
} from '../../agent/holographic-ui-store'
import { BuiltinSkillsPanel } from '../../components/settings/BuiltinSkillsPanel'
import { ModulesPanel } from '../../components/settings/ModulesPanel'
import { PermissionPanel } from '../../components/settings/PermissionPanel'
import { PluginSection } from '../../components/settings/PluginSection'
import { PluginsPanel } from '../../components/settings/PluginsPanel'
import { Section } from '../../components/settings/SettingsRow'
import { ToolsPanel } from '../../components/settings/ToolsPanel'
import { WorkflowsPanel } from '../../components/settings/WorkflowsPanel'
import { GithubDiscoverPane } from '../../github-discover/GithubDiscoverPane'
import { GithubDiscoverSettings } from '../../github-discover/GithubDiscoverSettings'
import { getSettingsSections } from '../../plugin/registry'
import { UiSlot } from '../../plugin/UiSlot'
import { useDesktop } from '../../store'

const CENTER_TABS: Array<{ id: CapabilitiesTab; label: string }> = [
  { id: 'plugins', label: '插件' },
  { id: 'tools', label: '工具与权限' },
  { id: 'skills', label: '内置 Skill' },
  { id: 'modules', label: '模块' },
  { id: 'workflows', label: '工作流' },
  { id: 'discover', label: '生态发现' },
]

/**
 * Level 2 fullscreen workshop (`activeWorkshop === 'capabilities'`).
 *
 * Hosts the full plugin/tool/skill/module/workflow/GitHub-discover management
 * panels without leaving the workspace context or opening a monolithic
 * Settings modal.
 */
export function CapabilitiesCenter() {
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const ui = getHolographicUi()
  const open = ui.activeWorkshop === 'capabilities'
  const { plugins } = useDesktop()
  const sections = useMemo(() => getSettingsSections(plugins), [plugins])
  const activeSection = ui.pluginSettingsId
    ? (sections.find((sec) => sec.pluginId === ui.pluginSettingsId) ?? null)
    : null

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (getHolographicUi().pluginSettingsId) {
        openPluginSettings(null)
      } else {
        closeWorkshop()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open])

  if (!open) return null

  const tab = ui.capabilitiesTab

  return (
    <div className="cap-workshop-back" role="presentation" onMouseDown={() => closeWorkshop()}>
      <div
        className="cap-workshop"
        role="dialog"
        aria-modal="true"
        aria-label="能力与工作流中心"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="cap-workshop-head">
          <div className="cap-workshop-title">
            <h2>能力与工作流中心</h2>
            <nav className="cap-workshop-tabs" role="tablist" aria-label="能力分类">
              {CENTER_TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  className={tab === item.id ? 'cap-workshop-tab on' : 'cap-workshop-tab'}
                  onClick={() => {
                    openPluginSettings(null)
                    setCapabilitiesTab(item.id)
                  }}
                >
                  {item.label}
                </button>
              ))}
            </nav>
          </div>
          <button
            type="button"
            className="cap-icon-btn cap-workshop-close"
            aria-label="关闭能力中心"
            onClick={() => closeWorkshop()}
          >
            ×
          </button>
        </header>

        <div className="cap-workshop-body">
          {tab === 'plugins' ? (
            activeSection ? (
              <div className="cap-workshop-section">
                <button
                  type="button"
                  className="cap-back-btn"
                  onClick={() => openPluginSettings(null)}
                >
                  ← 返回插件列表
                </button>
                <UiSlot id="settings.plugin-section">
                  <PluginSection key={activeSection.pluginId} contribution={activeSection} />
                </UiSlot>
              </div>
            ) : (
              <div className="cap-workshop-plugins">
                {sections.length > 0 ? (
                  <div className="cap-plugin-sec-bar" aria-label="插件配置">
                    <span className="cap-plugin-sec-label">插件配置：</span>
                    {sections.map((sec) => (
                      <button
                        key={`${sec.pluginId}:${sec.title}`}
                        type="button"
                        className="cap-plugin-sec-chip"
                        onClick={() => openPluginSettings(sec.pluginId)}
                      >
                        ⚙ {sec.title}
                      </button>
                    ))}
                  </div>
                ) : null}
                <UiSlot id="settings.plugins">
                  <Section title="插件">
                    <PluginsPanel />
                  </Section>
                </UiSlot>
              </div>
            )
          ) : null}

          {tab === 'tools' ? (
            <UiSlot id="settings.tools">
              <ToolsPanel
                policy={
                  <UiSlot id="settings.permissions">
                    <PermissionPanel />
                  </UiSlot>
                }
              />
            </UiSlot>
          ) : null}

          {tab === 'skills' ? (
            <UiSlot id="settings.builtin-skills">
              <BuiltinSkillsPanel />
            </UiSlot>
          ) : null}

          {tab === 'modules' ? (
            <UiSlot id="settings.modules">
              <ModulesPanel />
            </UiSlot>
          ) : null}

          {tab === 'workflows' ? (
            <UiSlot id="settings.workflows">
              <WorkflowsPanel />
            </UiSlot>
          ) : null}

          {tab === 'discover' ? (
            <div className="cap-discover-stack">
              <GithubDiscoverSettings />
              <div className="cap-discover-stage">
                <GithubDiscoverPane location="stage" />
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

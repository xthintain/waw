// 设置面板外壳：标题栏、导航、内容分派与缩放边缘。
//
// 各分节实现在 ./settings/（通用 / 外观 / 快捷键 / 插件 等各一个文件），
// 本文件只保留布局与选中态，分节自身从 store 取数，props 不变。
import { useEffect, useState } from 'react'
import { getSettingsSections } from '../plugin/registry'
import { UiSlot } from '../plugin/UiSlot'
import { PANEL_EDGES } from '../settings/panel-geometry'
import { useDesktop } from '../store'
import { getTuiHostBase } from '../agent/tui-host-api'
import { HistoryPanel } from './settings/HistoryPanel'
import { ModelsPanel } from './settings/models/ModelsPanel'
import { ModulesPanel } from './settings/ModulesPanel'
import { NetdiskPanel } from './settings/NetdiskPanel'
import { WorkflowsPanel } from './settings/WorkflowsPanel'
import { PermissionPanel } from './settings/PermissionPanel'
import { ToolsPanel } from './settings/ToolsPanel'
import { BuiltinSkillsPanel } from './settings/BuiltinSkillsPanel'
import { usePanelRect } from './settings/usePanelRect'
import { GeneralPanel } from './settings/GeneralPanel'
import { TypographyPanel } from './settings/TypographyPanel'
import { KeybindingsPanel } from './settings/KeybindingsPanel'
import { PluginsPanel } from './settings/PluginsPanel'
import { PluginSection } from './settings/PluginSection'
import { NAV_GROUPS, NavButton, navKey } from './settings/SettingsNav'
import { Section } from './settings/SettingsRow'

export function Settings() {
  const { commands, plugins, dispatch, state } = useDesktop()
  const sections = getSettingsSections(plugins)
  const [section, setSection] = useState(state.settingsSection ?? '通用')
  // 旧版本存过「主题文字」这类已改名的分节：落到空页比落回「通用」更糟。
  useEffect(() => {
    const keys = new Set([
      ...NAV_GROUPS.flatMap((group) => group.items.map((item) => item.key)),
      ...sections.map(navKey),
    ])
    if (!keys.has(section)) setSection('通用')
  }, [section, sections])
  const { rect, dragging, resizing, beginMove, beginResize, reset } = usePanelRect()
  // The card is resizable, so "compact" follows the card, not the window.
  const wide = rect.width >= 800
  const active = sections.find((item) => navKey(item) === section)

  const cardClass = [
    'settings-card',
    wide ? '' : 'compact',
    dragging ? 'dragging' : '',
    resizing ? 'resizing' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <UiSlot id="settings">
      <div
        className={cardClass}
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
      >
        <UiSlot id="settings.head">
          <header
            className="settings-head"
            title="拖动移动 · 双击复位"
            onPointerDown={beginMove}
            onDoubleClick={reset}
          >
            <div className="settings-brand">
              <span className="settings-brand-mark" aria-hidden>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <rect x="1.5" y="1.5" width="5.2" height="5.2" rx="1.5" fill="currentColor" />
                  <rect
                    x="9.3"
                    y="1.5"
                    width="5.2"
                    height="5.2"
                    rx="1.5"
                    fill="currentColor"
                    opacity="0.55"
                  />
                  <rect
                    x="1.5"
                    y="9.3"
                    width="5.2"
                    height="5.2"
                    rx="1.5"
                    fill="currentColor"
                    opacity="0.55"
                  />
                  <rect x="9.3" y="9.3" width="5.2" height="5.2" rx="1.5" fill="currentColor" />
                </svg>
              </span>
              <span className="settings-brand-name" id="desk-dialog-title">
                设置
              </span>
            </div>
            <button
              type="button"
              className="settings-close"
              aria-label="关闭"
              onClick={() => dispatch({ type: 'dialog', dialog: null })}
            >
              ×
            </button>
          </header>
        </UiSlot>
        <UiSlot id="settings.nav">
          <nav className="settings-nav" aria-label="设置分节">
            {NAV_GROUPS.map((group) => {
              const before = group.items.filter((item) => item.key !== '关于')
              const after = group.items.filter((item) => item.key === '关于')
              return (
                <div key={group.title} className="settings-nav-group">
                  <p className="settings-nav-group-title">{group.title}</p>
                  {before.map((item) => (
                    <NavButton
                      key={item.key}
                      label={item.label}
                      icon={item.icon}
                      active={section === item.key}
                      onClick={() => setSection(item.key)}
                    />
                  ))}
                  {group.title === '其他'
                    ? sections.map((item) => (
                        <NavButton
                          key={navKey(item)}
                          label={item.title}
                          icon="plug"
                          active={section === navKey(item)}
                          onClick={() => setSection(navKey(item))}
                        />
                      ))
                    : null}
                  {after.map((item) => (
                    <NavButton
                      key={item.key}
                      label={item.label}
                      icon={item.icon}
                      active={section === item.key}
                      onClick={() => setSection(item.key)}
                    />
                  ))}
                </div>
              )
            })}
            <p className="settings-nav-foot">本地运行 · v{__APP_VERSION__}</p>
          </nav>
        </UiSlot>
        <UiSlot id="settings.content">
          <div className="settings-content">
            {section === '通用' ? (
              <UiSlot id="settings.general">
                <GeneralPanel />
              </UiSlot>
            ) : null}
            {section === '外观与壁纸' ? (
              <UiSlot id="settings.typography">
                <TypographyPanel />
              </UiSlot>
            ) : null}
            {section === '模型' ? (
              <UiSlot id="settings.models">
                <ModelsPanel />
              </UiSlot>
            ) : null}
            {section === '模块' ? (
              <UiSlot id="settings.modules">
                <ModulesPanel />
              </UiSlot>
            ) : null}
            {section === '工作流' ? (
              <UiSlot id="settings.workflows">
                <WorkflowsPanel />
              </UiSlot>
            ) : null}
            {section === '会话' ? (
              <UiSlot id="settings.history">
                <HistoryPanel />
              </UiSlot>
            ) : null}
            {section === '百度网盘' ? (
              <UiSlot id="settings.netdisk">
                <NetdiskPanel />
              </UiSlot>
            ) : null}
            {section === '快捷键' ? (
              <UiSlot id="settings.keybindings">
                <KeybindingsPanel commands={commands} />
              </UiSlot>
            ) : null}
            {section === '工具与权限' ? (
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
            {section === '内置 Skill' ? (
              <UiSlot id="settings.builtin-skills">
                <BuiltinSkillsPanel />
              </UiSlot>
            ) : null}
            {section === '插件' ? (
              <UiSlot id="settings.plugins">
                <Section title="插件">
                  <PluginsPanel />
                </Section>
              </UiSlot>
            ) : null}
            {section === '关于' ? (
              <UiSlot id="settings.about">
                <Section title="关于">
                  <div className="settings-row">
                    <span className="settings-row-label">版本</span>
                    <span className="settings-row-value">{__APP_VERSION__}</span>
                  </div>
                  <div className="settings-row">
                    <span className="settings-row-label">仓库</span>
                    <span className="settings-row-value">xthintain/web-agent</span>
                  </div>
                  <div className="settings-row">
                    <span className="settings-row-label">运行时</span>
                    <span className="settings-row-value">{getTuiHostBase()}（kernelFeed）</span>
                  </div>
                </Section>
              </UiSlot>
            ) : null}
            {active ? (
              <UiSlot id="settings.plugin-section">
                <PluginSection key={navKey(active)} contribution={active} />
              </UiSlot>
            ) : null}
          </div>
        </UiSlot>
        {PANEL_EDGES.map((edge) => (
          <span
            key={edge}
            className={`settings-resize ${edge}`}
            role="separator"
            aria-label={`调整设置面板大小（${edge}）`}
            onPointerDown={(event) => beginResize(edge, event)}
          />
        ))}
      </div>
    </UiSlot>
  )
}

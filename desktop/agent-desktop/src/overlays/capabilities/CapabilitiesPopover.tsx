import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { getPluginsVersion, subscribePluginsUpdated } from '../../agent/host-events'
import {
  closePopover,
  getHolographicUi,
  getHolographicUiVersion,
  openPluginSettings,
  openWorkshop,
  subscribeHolographicUi,
  type CapabilitiesTab,
} from '../../agent/holographic-ui-store'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchPlugins,
  tuiFetchWorkflowTemplates,
  tuiServerControl,
  tuiStartWorkflowRun,
} from '../../agent/tui-host-api'
import type { TuiServerRow, TuiWorkflowTemplate } from '../../agent/tui-types'
import { PluginSection } from '../../components/settings/PluginSection'
import { buildPluginCatalog, pluginKindLabel } from '../../lib/plugin-catalog'
import { setPluginEnabled, useHostPluginFiles, usePluginEntries } from '../../plugin/backend/boot'
import { getSettingsSections } from '../../plugin/registry'
import { UiSlot } from '../../plugin/UiSlot'
import { useDesktop } from '../../store'

const QUICK_TABS: Array<{ id: CapabilitiesTab; label: string }> = [
  { id: 'plugins', label: '插件' },
  { id: 'tools', label: '工具' },
  { id: 'skills', label: 'Skill' },
  { id: 'modules', label: '模块' },
  { id: 'workflows', label: '工作流' },
  { id: 'discover', label: '发现' },
]

/**
 * Level 1 contextual popover anchored above `.ask`.
 *
 * Gives instant toggle access to installed plugins/MCP/skills, inline plugin
 * settings (⚙), and quick workflow template launching — with a single `⤢`
 * button to promote into the fullscreen `CapabilitiesCenter`.
 */
export function CapabilitiesPopover() {
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const ui = getHolographicUi()
  const open = ui.activePopover === 'capabilities'

  const { plugins, session } = useDesktop()
  const hostFiles = useHostPluginFiles()
  const uiEntries = usePluginEntries()
  const pluginsVersion = useSyncExternalStore(subscribePluginsUpdated, getPluginsVersion)

  const [servers, setServers] = useState<TuiServerRow[]>([])
  const [templates, setTemplates] = useState<TuiWorkflowTemplate[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [statusNote, setStatusNote] = useState('')
  const [error, setError] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)

  const sections = useMemo(() => getSettingsSections(plugins), [plugins])
  const activeSection = ui.pluginSettingsId
    ? (sections.find((sec) => sec.pluginId === ui.pluginSettingsId) ?? null)
    : null

  const refresh = useCallback(async () => {
    const ok = isTuiHostConnected() || (await probeTuiHost())
    if (!ok) {
      setServers([])
      setTemplates([])
      setError('TUI host 未连接，仅显示本地 UI 插件')
      return
    }
    setError('')
    const [nextServers, nextTemplates] = await Promise.all([
      tuiFetchPlugins(),
      tuiFetchWorkflowTemplates(),
    ])
    setServers(nextServers)
    setTemplates((nextTemplates ?? []).filter((t) => t.trigger !== 'design-tree'))
  }, [])

  useEffect(() => {
    if (!open) return
    void refresh()
  }, [open, pluginsVersion, refresh])

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closePopover()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (getHolographicUi().pluginSettingsId) {
        openPluginSettings(null)
      } else {
        closePopover()
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const catalog = useMemo(
    () => buildPluginCatalog({ hostFiles, uiEntries, servers }),
    [hostFiles, uiEntries, servers],
  )

  if (!open) return null

  const findSectionForItem = (name: string, serverId?: string) =>
    sections.find((sec) => sec.pluginId === name || (serverId && sec.pluginId === serverId)) ?? null

  const toggleItem = async (item: (typeof catalog)[number]) => {
    setBusyId(item.key)
    setError('')
    try {
      if (item.source === 'plugin') {
        const res = await setPluginEnabled(item.name, !item.enabled)
        if (!res.ok) setError(res.reason ?? '切换插件状态失败')
      } else if (item.serverId) {
        const res = await tuiServerControl(item.serverId, 'toggle')
        if (!res.ok) setError(res.reason ?? '切换服务状态失败')
      }
      await refresh()
    } finally {
      setBusyId(null)
    }
  }

  const runTemplate = async (template: TuiWorkflowTemplate) => {
    setBusyId(`wf:${template.id}`)
    setError('')
    setStatusNote('')
    try {
      const res = await tuiStartWorkflowRun({
        templateId: template.id,
        sessionId: session.id,
      })
      if (!res.ok) {
        setError(`启动「${template.name}」失败：${res.message ?? '未知错误'}`)
      } else {
        setStatusNote(`已启动工作流「${template.name}」`)
      }
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div
      ref={rootRef}
      className="cap-popover"
      role="dialog"
      aria-label="能力与工作流"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <header className="cap-popover-head">
        <div className="cap-popover-title">
          {activeSection ? (
            <button
              type="button"
              className="cap-icon-btn"
              aria-label="返回能力清单"
              onClick={() => openPluginSettings(null)}
            >
              ←
            </button>
          ) : null}
          <strong>{activeSection ? activeSection.title : '能力与工作流'}</strong>
        </div>
        <div className="cap-popover-actions">
          <button
            type="button"
            className="cap-icon-btn"
            title="全屏详情"
            aria-label="全屏详情"
            onClick={() => openWorkshop('capabilities')}
          >
            ⤢
          </button>
          <button
            type="button"
            className="cap-icon-btn"
            aria-label="关闭"
            onClick={() => closePopover()}
          >
            ×
          </button>
        </div>
      </header>

      <div className="cap-popover-body">
        {error ? <p className="cap-inline-err">{error}</p> : null}
        {statusNote ? <p className="cap-inline-ok">{statusNote}</p> : null}

        {activeSection ? (
          <div className="cap-inline-plugin-settings">
            <UiSlot id="settings.plugin-section">
              <PluginSection key={activeSection.pluginId} contribution={activeSection} />
            </UiSlot>
          </div>
        ) : (
          <>
            <section className="cap-group">
              <div className="cap-group-head">
                <span>插件 / MCP / Skill</span>
                <span className="cap-group-count">{catalog.length}</span>
              </div>
              {catalog.length === 0 ? (
                <p className="cap-empty">暂无已安装能力</p>
              ) : (
                <ul className="cap-list">
                  {catalog.slice(0, 12).map((item) => {
                    const sec = findSectionForItem(item.name, item.serverId)
                    return (
                      <li key={item.key} className="cap-row">
                        <div className="cap-row-main">
                          <span className="cap-row-name">
                            <i className={item.enabled ? 'dot on' : 'dot'} aria-hidden />
                            <strong>{item.name}</strong>
                            <span className="cap-kind">{pluginKindLabel(item.kind)}</span>
                          </span>
                          <span className="cap-row-note">{item.note}</span>
                        </div>
                        <div className="cap-row-controls">
                          {sec ? (
                            <button
                              type="button"
                              className="cap-icon-btn"
                              title={`配置 ${sec.title}`}
                              aria-label={`配置 ${sec.title}`}
                              onClick={() => openPluginSettings(sec.pluginId)}
                            >
                              ⚙
                            </button>
                          ) : null}
                          <button
                            type="button"
                            role="switch"
                            aria-checked={item.enabled}
                            aria-label={item.name}
                            className={item.enabled ? 'switch on' : 'switch'}
                            disabled={busyId === item.key}
                            onClick={() => void toggleItem(item)}
                          >
                            <span />
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            <section className="cap-group">
              <div className="cap-group-head">
                <span>快捷工作流</span>
                <span className="cap-group-count">{templates.length}</span>
              </div>
              {templates.length === 0 ? (
                <p className="cap-empty">暂无可启动模板</p>
              ) : (
                <ul className="cap-list">
                  {templates.slice(0, 6).map((template) => (
                    <li key={template.id} className="cap-row">
                      <div className="cap-row-main">
                        <span className="cap-row-name">
                          <strong>{template.name}</strong>
                        </span>
                        <span className="cap-row-note">{template.description || template.id}</span>
                      </div>
                      <button
                        type="button"
                        className="cap-run-btn"
                        disabled={busyId === `wf:${template.id}`}
                        onClick={() => void runTemplate(template)}
                      >
                        {busyId === `wf:${template.id}` ? '启动中…' : '运行'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>

      <footer className="cap-popover-foot">
        {QUICK_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className="cap-foot-tab"
            onClick={() => openWorkshop('capabilities', { capabilitiesTab: tab.id })}
          >
            {tab.label}
          </button>
        ))}
      </footer>
    </div>
  )
}

// 设置 → 插件：宿主/浏览器两半的插件清单、Tool servers 与 skill 安装。
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { setPluginEnabled, useHostPluginFiles, usePluginEntries } from '../../plugin/backend/boot'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchPlugins,
  tuiServerControl,
} from '../../agent/tui-host-api'
import { getPluginsVersion, subscribePluginsUpdated } from '../../agent/host-events'
import type { TuiServerRow } from '../../agent/tui-types'
import { SkillMarketPanel } from './SkillMarketPanel'

export function PluginsPanel() {
  const hostRows = useHostPluginFiles()
  const uiRows = usePluginEntries()
  const [servers, setServers] = useState<TuiServerRow[]>([])
  const [hubNote, setHubNote] = useState('')
  const [hubError, setHubError] = useState('')
  const [busyId, setBusyId] = useState('')
  // Another window switched a plugin off: the host pushes `plugins_updated`,
  // and the hub list re-fetches instead of waiting for a reload.
  const pluginsVersion = useSyncExternalStore(subscribePluginsUpdated, getPluginsVersion)

  const refresh = useCallback(async () => {
    const ok = isTuiHostConnected() || (await probeTuiHost())
    if (!ok) {
      setHubNote('TUI host 未连接 — 内核半（tools/MCP）不可用，仅本地 UI fallback')
      setServers([])
      return
    }
    setHubNote('')
    setServers(await tuiFetchPlugins())
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh, pluginsVersion])

  const control = async (id: string, op: 'toggle' | 'remove') => {
    setBusyId(id)
    setHubError('')
    const r = await tuiServerControl(id, op)
    setBusyId('')
    if (!r.ok) {
      setHubError(r.reason ?? '操作失败')
      return
    }
    await refresh()
  }

  const uiByName = new Map(uiRows.map((r) => [r.name, r]))
  const names = new Set([...hostRows.map((r) => r.name), ...uiRows.map((r) => r.name)])

  return (
    <>
      <p className="settings-row-note plugins-lead">
        同一 *.plugin.mjs：tui-host 加载内核半（tools / modules / MCP），浏览器加载 UI 半（面板 /
        设置 / 命令）。开关以 host 为准。
      </p>
      <h4 className="settings-subhead">已安装插件</h4>
      {[...names].sort().map((name) => {
        const host = hostRows.find((r) => r.name === name)
        const ui = uiByName.get(name)
        const state = host?.state ?? ui?.state ?? 'failed'
        const loaded = state === 'loaded'
        const note =
          host?.state === 'failed' && host.reason
            ? `内核：${host.reason}`
            : ui?.state === 'failed' && ui.reason
              ? `UI：${ui.reason}`
              : `内核 ${host?.state ?? '—'} · UI ${ui?.state ?? '—'}`
        return (
          <div key={name} className="settings-row plugin-row">
            <div className="settings-row-copy">
              <span className="settings-row-label">
                <i className={loaded ? 'dot on' : 'dot'} />
                {name}
                <i className="chip">{state}</i>
              </span>
              <span className="settings-row-note">{note}</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={loaded}
              aria-label={name}
              className={loaded ? 'switch on' : 'switch'}
              onClick={() => void setPluginEnabled(name, !loaded)}
            >
              <span />
            </button>
          </div>
        )
      })}
      {names.size === 0 ? (
        <p className="settings-row-note">
          没有插件 — 放到 ~/.waw/tui/plugins/ 或 desktop/agent-desktop/src/plugins/，然后重启
          tui-host。
        </p>
      ) : null}

      <h4 className="settings-subhead">Tool servers（Hub）</h4>
      {hubNote ? <p className="settings-error">{hubNote}</p> : null}
      {hubError ? <p className="settings-error">{hubError}</p> : null}
      {servers.map((s) => {
        const isSkill = s.kind === 'skill'
        return (
          <div key={s.id} className="settings-row plugin-row">
            <div className="settings-row-copy">
              <span className="settings-row-label">
                <i className={s.state === 'active' || s.enabled ? 'dot on' : 'dot'} />
                {s.name || s.id}
                <i className="chip">{isSkill ? 'skill' : s.transport}</i>
              </span>
              <span className="settings-row-note">
                {isSkill
                  ? `${s.state} · ${s.files ?? 0} 文件 · ${s.source ?? ''} ${s.ref ?? ''}`
                  : `${s.state} · 工具 ${s.toolCount} · ${s.origin}`}
                {s.error ? ` · ${s.error}` : ''}
              </span>
              {isSkill && s.description ? (
                <span className="settings-row-note">{s.description}</span>
              ) : null}
            </div>
            <div className="settings-row-control">
              {s.origin === 'config' ? null : (
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busyId === s.id}
                  onClick={() => void control(s.id, 'remove')}
                >
                  删除
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={s.enabled}
                aria-label={`${s.name || s.id} 启用`}
                className={s.enabled ? 'switch on' : 'switch'}
                disabled={busyId === s.id}
                onClick={() => void control(s.id, 'toggle')}
              >
                <span />
              </button>
            </div>
          </div>
        )
      })}
      {!hubNote && servers.length === 0 ? (
        <p className="settings-row-note">
          暂无 tool server（插件 tools.register 或 MCP addServer）。
        </p>
      ) : null}

      <h4 className="settings-subhead">安装 skill</h4>
      <p className="settings-row-note">
        从 GitHub 或 ClawHub 安装 skill 书到 ~/.waw/tui/skills/&lt;id&gt;。它不是工具：装好后模型用
        skill::read 读取，再照做。GitHub 仓库若只有 MCP 包、没有 SKILL.md，会提示改用 npm。
      </p>
      <SkillMarketPanel onInstalled={() => void refresh()} />
    </>
  )
}

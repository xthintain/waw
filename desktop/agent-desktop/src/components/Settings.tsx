import { useEffect, useState, type ReactNode } from 'react'
import { keyChips, type ResolvedCommand } from '../command/registry'
import { setPluginEnabled, useHostPluginFiles, usePluginEntries } from '../plugin/backend/boot'
import {
  getSettingsSections,
  readPluginSettings,
  writePluginSetting,
  type RegisteredBackground,
} from '../plugin/registry'
import type { SettingsField, SettingsSectionContribution } from '../plugin/types'
import { REASONING_EFFORT_USAGE, REASONING_OPTIONS } from '../llm/reasoning'
import { useAppSettings, type AppSettings, bumpUiZoom, resetUiZoom } from '../settings/app-settings'
import { FONT_FAMILY_OPTIONS, FONT_SIZE_OPTIONS, UI_ZOOM_STEP } from '../settings/typography'
import { useDesktop } from '../store'
import type { BackgroundSelection } from '../types'
import { HistoryPanel } from './settings/HistoryPanel'
import { ModelsPanel } from './settings/ModelsPanel'
import { ModulesPanel } from './settings/ModulesPanel'
import { ThemeSelect } from './settings/ThemeSelect'
import { PermissionPanel } from './settings/PermissionPanel'
import { ToolsPanel } from './settings/ToolsPanel'
import { isTuiHostConnected, probeTuiHost, tuiFetchPlugins } from '../agent/tui-bridge'
import type { TuiServerRow } from '../agent/tui-types'

type Value = string | boolean

const GENERAL_FIELDS: SettingsField[] = [
  {
    kind: 'segmented',
    id: 'appearance',
    label: '外观',
    description: '决定界面明暗',
    options: [
      { value: 'light', label: '浅色' },
      { value: 'dark', label: '深色' },
      { value: 'system', label: '跟随系统' },
    ],
    default: 'light',
  },
  {
    kind: 'select',
    id: 'language',
    label: '语言',
    description: '菜单与提示文字',
    options: [
      { value: 'zh-CN', label: '简体中文' },
      { value: 'en', label: 'English' },
      { value: 'ja', label: '日本語' },
    ],
    default: 'zh-CN',
  },
  {
    kind: 'input',
    id: 'workspaceRoot',
    label: '工作区根目录',
    description: '本机项目路径（本地落盘，尚未驱动 agent）',
    placeholder: '~/gitRepo/web-agent',
    default: '',
  },
  {
    kind: 'toggle',
    id: 'restoreSession',
    label: '启动时恢复上次会话',
    description: '重新打开时回到最近的会话',
    default: true,
  },
  {
    kind: 'toggle',
    id: 'minimizeToTray',
    label: '关闭窗口最小化到托盘',
    description: '常驻后台，加速下次唤起',
    default: false,
  },
  {
    kind: 'segmented',
    id: 'reasoning',
    label: '推理强度默认值',
    description: `新会话默认思考深度（合集：${REASONING_EFFORT_USAGE.replace(/\|/g, '/')}）`,
    options: REASONING_OPTIONS.map((item) => ({ value: item.value, label: item.label })),
    default: 'medium',
  },
  {
    kind: 'segmented',
    id: 'sendKey',
    label: '发送快捷键',
    description: 'Enter 发送，Ctrl+Enter 换行',
    options: [
      { value: 'enter', label: 'Enter' },
      { value: 'ctrl-enter', label: 'Ctrl+Enter' },
    ],
    default: 'enter',
  },
]

const TOOLS_FIELDS: SettingsField[] = [
  {
    kind: 'toggle',
    id: 'browserAutomation',
    label: '浏览器自动化',
    description: '允许打开与操作网页（本地开关，尚未接线）',
    default: true,
  },
]

const TYPOGRAPHY_FIELDS: SettingsField[] = [
  {
    kind: 'segmented',
    id: 'fontSize',
    label: '文字大小',
    description: '界面正文字号（聊天、侧栏、设置）',
    options: FONT_SIZE_OPTIONS,
    default: 'md',
  },
  {
    kind: 'select',
    id: 'fontFamily',
    label: '文字类型',
    description: '界面正文字体；等宽适合偏代码阅读',
    options: FONT_FAMILY_OPTIONS,
    default: 'default',
  },
]

const BUILTIN_SECTIONS = [
  '通用',
  '主题文字',
  '模型',
  '模块',
  '会话',
  '快捷键',
  '工具与权限',
  '插件',
  '关于',
]

export function Settings() {
  const { commands, images, plugins, dispatch } = useDesktop()
  const [app, patchApp] = useAppSettings()
  const sections = getSettingsSections(plugins)
  const [section, setSection] = useState('通用')
  const wide = useWide()
  const active = sections.find((item) => navKey(item) === section)

  return (
    <div className={wide ? 'settings-card' : 'settings-card compact'}>
      <header className="settings-head">
        <h2 id="desk-dialog-title">设置</h2>
        <button
          type="button"
          className="settings-close"
          aria-label="关闭"
          onClick={() => dispatch({ type: 'dialog', dialog: null })}
        >
          ×
        </button>
      </header>
      <nav className="settings-nav" aria-label="设置分节">
        {BUILTIN_SECTIONS.map((name) => (
          <button
            key={name}
            type="button"
            className={section === name ? 'on' : undefined}
            aria-current={section === name}
            onClick={() => setSection(name)}
          >
            {name}
          </button>
        ))}
        {sections.length > 0 ? <p className="settings-nav-group">插件</p> : null}
        {sections.map((item) => (
          <button
            key={navKey(item)}
            type="button"
            className={section === navKey(item) ? 'on' : undefined}
            aria-current={section === navKey(item)}
            onClick={() => setSection(navKey(item))}
          >
            {item.title}
          </button>
        ))}
      </nav>
      <div className="settings-content">
        {section === '通用' ? (
          <Section title="通用">
            {GENERAL_FIELDS.map((field) => (
              <FieldRow
                key={field.id}
                field={field}
                value={readAppValue(app, field.id)}
                onChange={(value) => writeAppValue(patchApp, field.id, value)}
              />
            ))}
            <BackgroundRows images={images} />
          </Section>
        ) : null}
        {section === '主题文字' ? (
          <Section title="主题文字">
            {TYPOGRAPHY_FIELDS.map((field) => (
              <FieldRow
                key={field.id}
                field={field}
                value={readAppValue(app, field.id)}
                onChange={(value) => writeAppValue(patchApp, field.id, value)}
              />
            ))}
            <ZoomRow zoom={app.uiZoom} />
            <p className="settings-row-note settings-typo-hint">
              快捷键：Ctrl+Shift+＋ 放大 · Ctrl+Shift+− 缩小 · Ctrl+Shift+0 重置
            </p>
          </Section>
        ) : null}
        {section === '模型' ? <ModelsPanel /> : null}
        {section === '模块' ? <ModulesPanel /> : null}
        {section === '会话' ? <HistoryPanel /> : null}
        {section === '快捷键' ? (
          <Section title="快捷键">
            <KeyTable commands={commands} />
          </Section>
        ) : null}
        {section === '工具与权限' ? (
          <ToolsPanel
            policy={
              <>
                <PermissionPanel />
                {TOOLS_FIELDS.map((field) => (
                  <FieldRow
                    key={field.id}
                    field={field}
                    value={readAppValue(app, field.id)}
                    onChange={(value) => writeAppValue(patchApp, field.id, value)}
                  />
                ))}
              </>
            }
          />
        ) : null}
        {section === '插件' ? (
          <Section title="插件">
            <PluginsPanel />
          </Section>
        ) : null}
        {section === '关于' ? (
          <Section title="关于">
            <div className="settings-row">
              <span className="settings-row-label">版本</span>
              <span className="settings-row-value">0.1.0</span>
            </div>
            <div className="settings-row">
              <span className="settings-row-label">仓库</span>
              <span className="settings-row-value">xthintain/web-agent</span>
            </div>
            <div className="settings-row">
              <span className="settings-row-label">运行时</span>
              <span className="settings-row-value">TUI host :5191（kernelFeed）</span>
            </div>
            <div className="settings-row">
              <span className="settings-row-label">模型目录</span>
              <span className="settings-row-value">本机配置</span>
            </div>
          </Section>
        ) : null}
        {active ? <PluginSection contribution={active} /> : null}
      </div>
    </div>
  )
}

function readAppValue(app: AppSettings, id: string): Value {
  const value = app[id as keyof AppSettings]
  if (typeof value === 'boolean' || typeof value === 'string') return value
  return ''
}

function writeAppValue(patchApp: (patch: Partial<AppSettings>) => void, id: string, value: Value) {
  patchApp({ [id]: value } as Partial<AppSettings>)
}

function navKey(section: SettingsSectionContribution): string {
  return `plugin:${section.pluginId}:${section.title}`
}

function useWide(): boolean {
  const query = '(min-width: 1100px)'
  const [wide, setWide] = useState(
    () => typeof window === 'undefined' || window.matchMedia(query).matches,
  )
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setWide(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return wide
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-section">
      <h3>{title}</h3>
      {children}
    </section>
  )
}

function ZoomRow({ zoom }: { zoom: number }) {
  const percent = Math.round(zoom * 100)
  return (
    <div className="settings-row">
      <div className="settings-row-copy">
        <span className="settings-row-label">界面缩放</span>
        <span className="settings-row-note">整页缩放；也可 Ctrl+Shift+＋ / −</span>
      </div>
      <div className="settings-row-control zoom-control" role="group" aria-label="界面缩放">
        <button
          type="button"
          className="zoom-btn"
          aria-label="缩小"
          onClick={() => bumpUiZoom(-UI_ZOOM_STEP)}
        >
          −
        </button>
        <span className="zoom-value" aria-live="polite">
          {percent}%
        </span>
        <button
          type="button"
          className="zoom-btn"
          aria-label="放大"
          onClick={() => bumpUiZoom(UI_ZOOM_STEP)}
        >
          ＋
        </button>
        <button type="button" className="btn ghost zoom-reset" onClick={() => resetUiZoom()}>
          重置
        </button>
      </div>
    </div>
  )
}

function FieldRow({
  field,
  value,
  onChange,
}: {
  field: SettingsField
  value: Value | undefined
  onChange: (value: Value) => void
}) {
  return (
    <div className="settings-row">
      <div className="settings-row-copy">
        <span className="settings-row-label">{field.label}</span>
        {field.description ? <span className="settings-row-note">{field.description}</span> : null}
      </div>
      <div className="settings-row-control">
        {field.kind === 'toggle' ? (
          <button
            type="button"
            role="switch"
            aria-checked={value === true}
            aria-label={field.label}
            className={value === true ? 'switch on' : 'switch'}
            onClick={() => onChange(value !== true)}
          >
            <span />
          </button>
        ) : null}
        {field.kind === 'select' ? (
          <ThemeSelect
            value={typeof value === 'string' ? value : field.default}
            options={field.options}
            ariaLabel={field.label}
            onChange={onChange}
          />
        ) : null}
        {field.kind === 'segmented' ? (
          <div className="segmented" role="group" aria-label={field.label}>
            {field.options.map((option) => (
              <button
                key={option.value}
                type="button"
                className={value === option.value ? 'on' : undefined}
                aria-pressed={value === option.value}
                onClick={() => onChange(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}
        {field.kind === 'input' ? (
          <input
            className="theme-field wide"
            type={field.secret ? 'password' : 'text'}
            value={typeof value === 'string' ? value : field.default}
            placeholder={field.placeholder}
            aria-label={field.label}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : null}
      </div>
    </div>
  )
}

function BackgroundRows({ images }: { images: RegisteredBackground[] }) {
  const { state, dispatch } = useDesktop()
  const background = state.background
  const value = background ? `${background.pluginId}:${background.imageId}` : 'none'

  const selectImage = (next: string) => {
    if (next === 'none') {
      dispatch({ type: 'background', background: null })
      return
    }
    const image = images.find((item) => `${item.pluginId}:${item.id}` === next)
    if (!image) return
    dispatch({
      type: 'background',
      background: selection(image, background?.scrim ?? 'mid'),
    })
  }

  const setScrim = (scrim: BackgroundSelection['scrim']) => {
    const image = images.find(
      (item) => item.pluginId === background?.pluginId && item.id === background?.imageId,
    )
    if (!image) return
    dispatch({ type: 'background', background: selection(image, scrim) })
  }

  return (
    <>
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-label">背景</span>
          <span className="settings-row-note">聊天区背景图，默认纯色</span>
        </div>
        <div className="settings-row-control">
          <ThemeSelect
            value={value}
            ariaLabel="背景"
            options={[
              { value: 'none', label: '默认纯色' },
              ...images.map((image) => ({
                value: `${image.pluginId}:${image.id}`,
                label: `${image.pluginName} · ${image.label}`,
              })),
            ]}
            onChange={selectImage}
          />
          <button
            type="button"
            className="btn ghost"
            disabled={background === null}
            onClick={() => dispatch({ type: 'background', background: null })}
          >
            清除
          </button>
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-label">背景遮罩</span>
          <span className="settings-row-note">叠在背景上的白色遮罩档</span>
        </div>
        <div className="settings-row-control">
          <div className="segmented" role="group" aria-label="背景遮罩">
            {SCRIMS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={background === null}
                className={background?.scrim === option.value ? 'on' : undefined}
                aria-pressed={background?.scrim === option.value}
                onClick={() => setScrim(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

const SCRIMS: { value: BackgroundSelection['scrim']; label: string }[] = [
  { value: 'weak', label: '弱' },
  { value: 'mid', label: '中' },
  { value: 'strong', label: '强' },
]

function selection(
  image: RegisteredBackground,
  scrim: BackgroundSelection['scrim'],
): BackgroundSelection {
  return { pluginId: image.pluginId, imageId: image.id, scrim }
}

function KeyTable({ commands }: { commands: ResolvedCommand[] }) {
  const groups: { name: string; items: ResolvedCommand[] }[] = []
  for (const command of commands) {
    let group = groups.find((item) => item.name === command.group)
    if (!group) {
      group = { name: command.group, items: [] }
      groups.push(group)
    }
    group.items.push(command)
  }

  return (
    <div className="key-table">
      {groups.map((group) => (
        <div key={group.name} className="key-group">
          <p className="settings-row-note">{group.name}</p>
          {group.items.map((command) => (
            <div key={command.id} className={command.conflictWith ? 'key-row conflict' : 'key-row'}>
              <span className="key-name">
                {command.label}
                {command.source === 'plugin' ? <i className="chip">插件</i> : null}
              </span>
              {command.conflictWith ? (
                <span className="key-conflict">与「{command.conflictWith}」冲突</span>
              ) : null}
              <span className="key-caps">
                {command.keys ? (
                  keyChips(command.keys).map((chip) => (
                    <kbd key={chip} className="cap">
                      {chip}
                    </kbd>
                  ))
                ) : (
                  <span className="key-none">仅命令栏</span>
                )}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

function PluginsPanel() {
  const hostRows = useHostPluginFiles()
  const uiRows = usePluginEntries()
  const [servers, setServers] = useState<TuiServerRow[]>([])
  const [hubNote, setHubNote] = useState('')

  useEffect(() => {
    void (async () => {
      const ok = isTuiHostConnected() || (await probeTuiHost())
      if (!ok) {
        setHubNote('TUI host 未连接 — 内核半（tools/MCP）不可用，仅本地 UI fallback')
        setServers([])
        return
      }
      setHubNote('')
      setServers(await tuiFetchPlugins())
    })()
  }, [])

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
      {servers.map((s) => (
        <div key={s.id} className="settings-row plugin-row">
          <div className="settings-row-copy">
            <span className="settings-row-label">
              <i className={s.state === 'active' || s.enabled ? 'dot on' : 'dot'} />
              {s.name || s.id}
              <i className="chip">{s.transport}</i>
            </span>
            <span className="settings-row-note">
              {s.state} · 工具 {s.toolCount} · {s.origin}
              {s.error ? ` · ${s.error}` : ''}
            </span>
          </div>
          <span className="settings-row-value">{s.enabled ? '开' : '关'}</span>
        </div>
      ))}
      {!hubNote && servers.length === 0 ? (
        <p className="settings-row-note">
          暂无 tool server（插件 tools.register 或 MCP addServer）。
        </p>
      ) : null}
    </>
  )
}

function PluginSection({ contribution }: { contribution: SettingsSectionContribution }) {
  const [values, setValues] = useState<Record<string, Value>>(() => {
    const stored = readPluginSettings(contribution.pluginId)
    const initial: Record<string, Value> = {}
    for (const field of contribution.fields) {
      const value = stored[field.id]
      if (field.kind === 'toggle') {
        initial[field.id] = typeof value === 'boolean' ? value : field.default
      } else {
        initial[field.id] = typeof value === 'string' ? value : field.default
      }
    }
    return initial
  })

  return (
    <Section title={contribution.title}>
      {contribution.fields.map((field) => (
        <FieldRow
          key={field.id}
          field={field}
          value={values[field.id]}
          onChange={(value) => {
            setValues((current) => ({ ...current, [field.id]: value }))
            writePluginSetting(contribution.pluginId, field.id, value)
          }}
        />
      ))}
      {contribution.render ? (
        <div className="plugin-settings-extra">{contribution.render()}</div>
      ) : null}
    </Section>
  )
}

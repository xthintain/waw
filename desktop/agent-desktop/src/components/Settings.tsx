import { useEffect, useState, type ReactNode } from 'react'
import { keyChips, type ResolvedCommand } from '../command/registry'
import { setPluginEnabled, usePluginEntries } from '../plugin/backend/boot'
import {
  getSettingsSections,
  readPluginSettings,
  writePluginSetting,
  type RegisteredBackground,
} from '../plugin/registry'
import type { SettingsField, SettingsSectionContribution } from '../plugin/types'
import { useAppSettings, type AppSettings } from '../settings/app-settings'
import { useDesktop } from '../store'
import type { BackgroundSelection } from '../types'
import { HistoryPanel } from './settings/HistoryPanel'
import { ModelsPanel } from './settings/ModelsPanel'
import { ModulesPanel } from './settings/ModulesPanel'
import { ThemeSelect } from './settings/ThemeSelect'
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
    description: '新会话默认思考深度（合集：off/none/minimal/low/medium/high/xhigh/max）',
    options: [
      { value: 'off', label: '关' },
      { value: 'none', label: 'none' },
      { value: 'minimal', label: 'minimal' },
      { value: 'low', label: 'low' },
      { value: 'medium', label: 'medium' },
      { value: 'high', label: 'high' },
      { value: 'xhigh', label: 'xhigh' },
      { value: 'max', label: 'max' },
    ],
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
    kind: 'segmented',
    id: 'shellPolicy',
    label: 'Shell 策略',
    description: '对齐桌面 vscode：询问 / 允许自定义 cwd / 拒绝',
    options: [
      { value: 'ask', label: '询问' },
      { value: 'allowCustomCwd', label: '允许 cwd' },
      { value: 'deny', label: '拒绝' },
    ],
    default: 'ask',
  },
  {
    kind: 'toggle',
    id: 'browserAutomation',
    label: '浏览器自动化',
    description: '允许打开与操作网页（本地开关，尚未接线）',
    default: true,
  },
]

const BUILTIN_SECTIONS = ['通用', '模型', '模块', '会话', '快捷键', '工具与权限', '插件', '关于']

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
            policy={TOOLS_FIELDS.map((field) => (
              <FieldRow
                key={field.id}
                field={field}
                value={readAppValue(app, field.id)}
                onChange={(value) => writeAppValue(patchApp, field.id, value)}
              />
            ))}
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
              <span className="settings-row-value">llm-hub HTTP（设置）↔ TUI config（运行）</span>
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
  const rows = usePluginEntries()
  const [servers, setServers] = useState<TuiServerRow[]>([])
  const [hubNote, setHubNote] = useState('')

  useEffect(() => {
    void (async () => {
      const ok = isTuiHostConnected() || (await probeTuiHost())
      if (!ok) {
        setHubNote('TUI host 未连接，无法读取 plugin-hub')
        setServers([])
        return
      }
      setHubNote('')
      setServers(await tuiFetchPlugins())
    })()
  }, [])

  return (
    <>
      <p className="settings-row-note plugins-lead">
        桌面 UI 插件（*.plugin.mjs）与 TUI plugin-hub（MCP / 工具服务器）分列如下。
      </p>
      <h4 className="settings-subhead">桌面 UI 插件</h4>
      {rows.map((row) => (
        <div key={row.name} className="settings-row plugin-row">
          <div className="settings-row-copy">
            <span className="settings-row-label">
              <i className={row.state === 'loaded' ? 'dot on' : 'dot'} />
              {row.name}
              <i className="chip">{row.state === 'loaded' ? 'plugin.mjs' : row.state}</i>
            </span>
            <span className="settings-row-note">
              {row.state === 'failed' && row.reason
                ? `加载失败：${row.reason}`
                : '本地 src/plugins/*.plugin.mjs'}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={row.state === 'loaded'}
            aria-label={row.name}
            className={row.state === 'loaded' ? 'switch on' : 'switch'}
            onClick={() => void setPluginEnabled(row.name, row.state !== 'loaded')}
          >
            <span />
          </button>
        </div>
      ))}
      {rows.length === 0 ? (
        <p className="settings-row-note">没有 UI 插件——把 *.plugin.mjs 放进 src/plugins/ 即可。</p>
      ) : null}

      <h4 className="settings-subhead">TUI Plugin Hub</h4>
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
          Hub 暂无工具服务器（在 TUI config/plugins 中声明 MCP）。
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
    </Section>
  )
}

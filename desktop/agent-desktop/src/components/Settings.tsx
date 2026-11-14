import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { keyChips, type ResolvedCommand } from '../command/registry'
import { setPluginEnabled, useHostPluginFiles, usePluginEntries } from '../plugin/backend/boot'
import {
  getSettingsSections,
  readPluginSettings,
  writePluginSetting,
  type RegisteredBackground,
} from '../plugin/registry'
import type { SettingsField, SettingsSectionContribution } from '../plugin/types'
import { subscribeSettings } from '../plugin/settings-events'
import { REASONING_EFFORT_USAGE, REASONING_OPTIONS } from '../llm/reasoning'
import { useAppSettings, type AppSettings, bumpUiZoom, resetUiZoom } from '../settings/app-settings'
import { FONT_FAMILY_OPTIONS, FONT_SIZE_OPTIONS, UI_ZOOM_STEP } from '../settings/typography'
import { ContributionBoundary, UiSlot } from '../plugin/UiSlot'
import { PANEL_EDGES } from '../settings/panel-geometry'
import { useDesktop } from '../store'
import type { BackgroundSelection } from '../types'
import { HistoryPanel } from './settings/HistoryPanel'
import { GraphicsRow } from './settings/GraphicsRow'
import { ModelsPanel } from './settings/models/ModelsPanel'
import { ModulesPanel } from './settings/ModulesPanel'
import { NetdiskPanel } from './settings/NetdiskPanel'
import { WorkflowsPanel } from './settings/WorkflowsPanel'
import { ThemeSelect } from './settings/ThemeSelect'
import { PermissionPanel } from './settings/PermissionPanel'
import { ToolsPanel } from './settings/ToolsPanel'
import { BuiltinSkillsPanel } from './settings/BuiltinSkillsPanel'
import { usePanelRect } from './settings/usePanelRect'
import { SkillMarketPanel } from './settings/SkillMarketPanel'
import {
  getTuiHostBase,
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchPlugins,
  tuiServerControl,
} from '../agent/tui-bridge'
import { getPluginsVersion, subscribePluginsUpdated } from '../agent/host-events'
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
    kind: 'segmented',
    id: 'reasoning',
    label: '推理强度默认值',
    description: `新会话默认思考深度（合集：${REASONING_EFFORT_USAGE.replace(/\|/g, '/')}）`,
    options: REASONING_OPTIONS.map((item) => ({ value: item.value, label: item.label })),
    default: 'medium',
  },
  {
    kind: 'segmented',
    id: 'toolCardStyle',
    label: '工具卡样式',
    description: '聊天里工具调用的画法：两拍卡（想/调）/ 网页版单行 / 极简单行',
    options: [
      { value: 'beats', label: '两拍卡' },
      { value: 'web', label: '网页版' },
      { value: 'line', label: '单行' },
    ],
    default: 'beats',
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

/**
 * 导航按用途分组（常规 / 模型与工具 / 其他）。插件贡献的 section 落在「其他」
 * 里、排在「关于」之前——它们是同一类东西（本机能力开关），不应该另起一组。
 */
type NavIconName =
  | 'sliders'
  | 'palette'
  | 'keyboard'
  | 'cube'
  | 'blocks'
  | 'flow'
  | 'shield'
  | 'book'
  | 'chat'
  | 'cloud'
  | 'plug'
  | 'info'

type NavItem = { key: string; label: string; icon: NavIconName }

const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: '常规',
    items: [
      { key: '通用', label: '通用', icon: 'sliders' },
      { key: '外观与壁纸', label: '外观与壁纸', icon: 'palette' },
      { key: '快捷键', label: '快捷键', icon: 'keyboard' },
    ],
  },
  {
    title: '模型与工具',
    items: [
      { key: '模型', label: '模型', icon: 'cube' },
      { key: '模块', label: '模块', icon: 'blocks' },
      { key: '工作流', label: '工作流', icon: 'flow' },
      { key: '工具与权限', label: '工具与权限', icon: 'shield' },
      { key: '内置 Skill', label: '内置 Skill', icon: 'book' },
    ],
  },
  {
    title: '其他',
    items: [
      { key: '会话', label: '会话', icon: 'chat' },
      { key: '百度网盘', label: '百度网盘', icon: 'cloud' },
      { key: '插件', label: '插件', icon: 'plug' },
      { key: '关于', label: '关于', icon: 'info' },
    ],
  },
]

function NavIcon({ name }: { name: NavIconName }) {
  const paths: Record<NavIconName, ReactNode> = {
    sliders: <path d="M2 4h6M10 4h2M2 8h2M6 8h6M2 12h8M12 12h0" />,
    palette: (
      <>
        <circle cx="8" cy="8" r="5.5" />
        <circle cx="6" cy="6.5" r="0.9" />
        <circle cx="10" cy="6.5" r="0.9" />
        <circle cx="8" cy="10" r="0.9" />
      </>
    ),
    keyboard: (
      <>
        <rect x="1.5" y="4" width="13" height="8" rx="2" />
        <path d="M4 7h0M7 7h0M10 7h0M4 10h8" />
      </>
    ),
    cube: <path d="M8 1.8 14 5v6l-6 3.2L2 11V5zM2 5l6 3 6-3M8 8v6" />,
    blocks: <path d="M2.5 2.5h5v5h-5zM8.5 2.5h5v5h-5zM2.5 8.5h5v5h-5zM8.5 8.5h5v5h-5z" />,
    flow: <path d="M4 2.5h4v3H4zM8 10.5h4v3H8zM6 5.5v3a2 2 0 0 0 2 2h0" />,
    shield: <path d="M8 1.8 13 4v4c0 3-2.2 5.4-5 6.2C5.2 13.4 3 11 3 8V4z" />,
    book: (
      <path d="M2.5 3.2A1.7 1.7 0 0 1 4.2 1.5h9.3v11.4H4.2a1.7 1.7 0 0 0-1.7 1.6zM2.5 3.2v11.3" />
    ),
    chat: <path d="M2 3h12v7H7l-3 3v-3H2z" />,
    cloud: <path d="M4.5 12.5a3 3 0 0 1-.3-6 3.6 3.6 0 0 1 7 0 2.6 2.6 0 0 1-.2 6z" />,
    plug: <path d="M6 1.8v3M10 1.8v3M4 4.8h8v3a4 4 0 0 1-8 0zM8 11.8v2.4" />,
    info: (
      <>
        <circle cx="8" cy="8" r="6" />
        <path d="M8 7.2v4M8 5h0" />
      </>
    ),
  }
  return (
    <svg
      className="settings-nav-icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {paths[name]}
    </svg>
  )
}

export function Settings() {
  const { commands, images, plugins, dispatch, state } = useDesktop()
  const [app, patchApp] = useAppSettings()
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
                  <GraphicsRow />
                </Section>
              </UiSlot>
            ) : null}
            {section === '外观与壁纸' ? (
              <UiSlot id="settings.typography">
                <Section title="外观与壁纸">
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
                <Section title="快捷键">
                  <KeyTable commands={commands} />
                </Section>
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

function readAppValue(app: AppSettings, id: string): Value {
  const value = app[id as keyof AppSettings]
  if (typeof value === 'boolean' || typeof value === 'string') return value
  return ''
}

function writeAppValue(patchApp: (patch: Partial<AppSettings>) => void, id: string, value: Value) {
  patchApp({ [id]: value } as Partial<AppSettings>)
}

function NavButton({
  label,
  icon,
  active,
  onClick,
}: {
  label: string
  icon: NavIconName
  active: boolean
  onClick: () => void
}) {
  return (
    <UiSlot id="settings.nav.item">
      <button
        type="button"
        className={active ? 'on' : undefined}
        aria-current={active}
        onClick={onClick}
      >
        <NavIcon name={icon} />
        <span>{label}</span>
      </button>
    </UiSlot>
  )
}

function navKey(section: SettingsSectionContribution): string {
  return `plugin:${section.pluginId}:${section.title}`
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
    <UiSlot id="settings.field">
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-label">{field.label}</span>
          {field.description ? (
            <span className="settings-row-note">{field.description}</span>
          ) : null}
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
    </UiSlot>
  )
}

function BackgroundRows({ images }: { images: RegisteredBackground[] }) {
  const { state, dispatch } = useDesktop()
  const background = state.background
  const currentImage = images.find(
    (item) => item.pluginId === background?.pluginId && item.id === background?.imageId,
  )
  // A stored selection whose plugin is disabled/booted late resolves to
  // nothing. Show the fallback explicitly instead of printing a raw id and
  // leaving the scrim buttons looking active but dead.
  const dangling = background !== null && !currentImage
  const value = currentImage ? `${currentImage.pluginId}:${currentImage.id}` : 'none'

  const selectImage = (next: string) => {
    if (next === 'none') {
      dispatch({ type: 'background', background: null })
      return
    }
    const image = images.find((item) => `${item.pluginId}:${item.id}` === next)
    if (!image) return
    dispatch({
      type: 'background',
      background: selection(image, background?.scrim ?? 'mid', background),
    })
  }

  const setScrim = (scrim: BackgroundSelection['scrim']) => {
    const image = images.find(
      (item) => item.pluginId === background?.pluginId && item.id === background?.imageId,
    )
    if (!image) return
    dispatch({ type: 'background', background: selection(image, scrim, background) })
  }

  return (
    <>
      {dangling ? (
        <div className="settings-row">
          <div className="settings-row-copy">
            <span className="settings-row-label">背景来源不可用</span>
            <span className="settings-row-note">
              当前背景来自已停用或尚未加载的插件，聊天区已回退纯色。
            </span>
          </div>
        </div>
      ) : null}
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
          <span className="settings-row-note">
            更柔和 = 更厚的白遮罩；更清晰 = 壁纸更明显（文字对比度更低）
          </span>
        </div>
        <div className="settings-row-control">
          <div className="segmented" role="group" aria-label="背景遮罩">
            {SCRIMS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={currentImage === null}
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
  { value: 'weak', label: '更柔和' },
  { value: 'mid', label: '平衡' },
  { value: 'strong', label: '更清晰' },
]

function selection(
  image: RegisteredBackground,
  scrim: BackgroundSelection['scrim'],
  previous?: BackgroundSelection | null,
): BackgroundSelection {
  const same =
    previous?.pluginId === image.pluginId && previous?.imageId === image.id ? previous : null
  // Spread the previous selection so fields added later (position, opacity…)
  // survive a scrim change by construction, not by remembering to list them.
  return {
    ...(same ?? {}),
    pluginId: image.pluginId,
    imageId: image.id,
    scrim,
  }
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

function PluginSection({ contribution }: { contribution: SettingsSectionContribution }) {
  const [values, setValues] = useState<Record<string, Value>>(() => valuesOf(contribution))

  // Another window (or the plugin itself via api.settings.set) may change the
  // record while this section is open. Follow it, so the controls never show a
  // snapshot that contradicts the gated UI.
  useEffect(() => {
    const sync = (changed?: string) => {
      if (changed !== undefined && changed !== contribution.pluginId) return
      const stored = readPluginSettings(contribution.pluginId)
      setValues((current) => {
        const next = { ...current }
        let dirty = false
        for (const field of contribution.fields) {
          const value = readFieldValue(field, stored)
          if (!Object.is(next[field.id], value)) {
            next[field.id] = value
            dirty = true
          }
        }
        return dirty ? next : current
      })
    }
    return subscribeSettings(sync)
  }, [contribution])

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
            try {
              field.onChange?.(value)
            } catch {
              // A plugin's reaction must not break the Settings page.
            }
          }}
        />
      ))}
      {contribution.render ? (
        <div className="plugin-settings-extra">
          <ContributionBoundary>
            <PluginNode render={contribution.render} />
          </ContributionBoundary>
        </div>
      ) : null}
    </Section>
  )
}

/** A child component so a throwing plugin panel is caught by the boundary. */
function PluginNode({ render }: { render: () => ReactNode }) {
  return <>{render()}</>
}

function readFieldValue(field: SettingsField, stored: Record<string, unknown>): Value {
  const value = stored[field.id]
  if (field.kind === 'toggle') return typeof value === 'boolean' ? value : field.default
  return typeof value === 'string' ? value : field.default
}

function valuesOf(contribution: SettingsSectionContribution): Record<string, Value> {
  const stored = readPluginSettings(contribution.pluginId)
  const initial: Record<string, Value> = {}
  for (const field of contribution.fields) initial[field.id] = readFieldValue(field, stored)
  return initial
}

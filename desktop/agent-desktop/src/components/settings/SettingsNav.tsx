// 设置页导航：分组模型、图标与小按钮。
import type { ReactNode } from 'react'
import type { SettingsSectionContribution } from '../../plugin/types'
import { UiSlot } from '../../plugin/UiSlot'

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

export const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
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

export function NavButton({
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

export function navKey(section: SettingsSectionContribution): string {
  return `plugin:${section.pluginId}:${section.title}`
}

/**
 * Built-in GitHub ecosystem discovery plugin (`waw-github-discover`),
 * registered at boot via the first-party desktop plugin registry.
 *
 * Contributes:
 *   - Docked side-pane tab (`发现`, icon `search`)
 *   - Focus-mode stage surface (`发现`)
 *   - Command palette entry
 *   - `/discover [关键词]` slash command
 *   - Settings section (`GitHub 发现`) for PAT configuration & quota probe
 */
import type { TuiDiscoverKind } from '../agent/tui-host-api'
import { registerPlugin } from '../plugin/registry'
import {
  DISCOVER_PANE_ID,
  DISCOVER_PANE_LOCAL_ID,
  DISCOVER_PLUGIN_ID,
  requestDiscoverSearch,
} from './discover-store'
import { GithubDiscoverPane } from './GithubDiscoverPane'
import { GithubDiscoverSettings } from './GithubDiscoverSettings'

function SideDiscover() {
  return <GithubDiscoverPane location="side" />
}

function StageDiscover() {
  return <GithubDiscoverPane location="stage" />
}

/** Open the GitHub Discover pane (or stage tab in focus mode), optionally running a query. */
export function openGithubDiscoverPane(query?: string, kind?: TuiDiscoverKind): void {
  if (query && query.trim()) {
    requestDiscoverSearch(query, kind)
  }
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('waw-open-pane', { detail: { paneId: DISCOVER_PANE_ID } }))
}

registerPlugin({
  id: DISCOVER_PLUGIN_ID,
  name: 'GitHub 生态发现',
  panes: [
    {
      id: DISCOVER_PANE_LOCAL_ID,
      label: '发现',
      icon: 'search',
      dock: true,
      component: SideDiscover,
    },
  ],
  surfaces: [
    {
      id: DISCOVER_PANE_LOCAL_ID,
      label: '发现',
      component: StageDiscover,
    },
  ],
  commands: [
    {
      id: 'github-discover.open',
      label: '打开 GitHub 生态发现',
      group: '插件与发现',
      run: () => openGithubDiscoverPane(),
    },
  ],
  slash: [
    {
      name: 'discover',
      description: '模糊搜索 GitHub 上的插件、MCP、Skill 与开源项目',
      usage: '/discover [关键词]',
      argPlaceholder: '数据库 mcp / pdf / playwrigt',
      run: (args) => {
        const value = args.trim()
        openGithubDiscoverPane(value || undefined)
        return value ? `正在 GitHub 生态发现中搜索「${value}」` : '已打开 GitHub 生态发现面板'
      },
    },
  ],
  settingsSections: [
    {
      pluginId: DISCOVER_PLUGIN_ID,
      title: 'GitHub 发现',
      fields: [
        {
          id: 'defaultKind',
          kind: 'segmented',
          label: '默认检索类别',
          default: 'all',
          options: [
            { value: 'all', label: '全部' },
            { value: 'skill', label: 'Skill' },
            { value: 'mcp', label: 'MCP' },
            { value: 'plugin', label: '插件' },
            { value: 'project', label: '项目' },
          ],
        },
      ],
      render: () => <GithubDiscoverSettings />,
    },
  ],
})

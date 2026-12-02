/**
 * The built-in browser, registered as a plugin at boot.
 *
 * The app ships no installable desktop plugins (`install-extras.mjs` is
 * deliberately empty), so a `.plugin.mjs` could not guarantee a built-in
 * browser. This is the registry's first-party path instead: a TS plugin with
 * the same contribution points third-party plugins will get — a docked side
 * pane tab, a focus-mode stage surface, a command, a slash command and a
 * settings section.
 */
import { registerPlugin } from '../plugin/registry'
import { BrowserPane } from './BrowserPane'
import { BrowserSettings } from './BrowserSettings'
import {
  BROWSER_PANE_ID,
  BROWSER_PLUGIN_ID,
  DEFAULT_BROWSER_HOMEPAGE,
  requestBrowserUrl,
} from './browser-store'
import { normalizeBrowserInput } from './browser-url'

function SideBrowser() {
  return <BrowserPane location="side" />
}

function StageBrowser() {
  return <BrowserPane location="stage" />
}

/** Open the pane (standard) or the stage tab (focus); App maps the id. */
export function openBrowserPane(url?: string): void {
  if (url) {
    const target = normalizeBrowserInput(url)
    if (target) requestBrowserUrl(target.url)
  }
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('waw-open-pane', { detail: { paneId: BROWSER_PANE_ID } }))
}

registerPlugin({
  id: BROWSER_PLUGIN_ID,
  name: '内置浏览器',
  panes: [
    {
      id: 'browser',
      label: '浏览器',
      icon: 'globe',
      dock: true,
      component: SideBrowser,
    },
  ],
  surfaces: [
    {
      id: 'browser',
      label: '浏览器',
      component: StageBrowser,
    },
  ],
  commands: [
    {
      id: 'browser.open',
      label: '打开浏览器',
      group: '浏览器',
      run: () => openBrowserPane(),
    },
  ],
  slash: [
    {
      name: 'browser',
      description: '打开内置浏览器，可带网址',
      usage: '/browser [网址]',
      argPlaceholder: 'https://example.com',
      run: (args) => {
        const value = args.trim()
        openBrowserPane(value || undefined)
        return value ? `正在打开 ${value}` : '正在打开浏览器'
      },
    },
  ],
  settingsSections: [
    {
      pluginId: BROWSER_PLUGIN_ID,
      title: '浏览器',
      fields: [
        {
          id: 'homepage',
          kind: 'input',
          label: '默认主页',
          placeholder: DEFAULT_BROWSER_HOMEPAGE,
          default: DEFAULT_BROWSER_HOMEPAGE,
        },
      ],
      render: () => <BrowserSettings />,
    },
  ],
})

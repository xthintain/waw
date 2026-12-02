/** Settings → 浏览器: engine, current page and the loopback CDP endpoint. */
import { useSyncExternalStore } from 'react'
import { browserSnapshot, getBrowserVersion, subscribeBrowser } from './browser-store'

export function BrowserSettings() {
  useSyncExternalStore(subscribeBrowser, getBrowserVersion, getBrowserVersion)
  const snapshot = browserSnapshot()
  return (
    <div className="browser-settings">
      <p className="browser-settings-note">
        内置浏览器以系统 WebView 运行：Windows 为 WebView2（Chromium/Blink），Linux / macOS 为系统
        WebKit。它不读取本机浏览器配置，站点数据保存在应用自己的浏览器目录。
      </p>
      <dl className="browser-settings-grid">
        <div>
          <dt>状态</dt>
          <dd>{snapshot.created ? '已启动' : '未启动'}</dd>
        </div>
        <div>
          <dt>当前页面</dt>
          <dd title={snapshot.url}>{snapshot.url || '—'}</dd>
        </div>
        <div>
          <dt>CDP 端点</dt>
          <dd>
            {snapshot.cdpPort
              ? `127.0.0.1:${snapshot.cdpPort}（仅本机）`
              : '不可用（仅 Windows WebView2）'}
          </dd>
        </div>
      </dl>
    </div>
  )
}

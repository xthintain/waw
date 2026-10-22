import { getAppSettings, subscribeAppSettings } from './app-settings'
import { FONT_FAMILY_CSS, FONT_SIZE_PX } from './typography'

function resolveTheme(appearance: 'light' | 'dark' | 'system'): 'light' | 'dark' {
  if (appearance === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return appearance
}

/** 主题明暗 + 正文字号/字体 + 界面缩放，写到 documentElement。 */
export function applyAppearanceTheme(): void {
  const settings = getAppSettings()
  const theme = resolveTheme(settings.appearance)
  const root = document.documentElement
  const zoom = settings.uiZoom
  root.dataset.theme = theme
  root.style.colorScheme = theme
  root.style.setProperty('--app-font-size', `${FONT_SIZE_PX[settings.fontSize]}px`)
  root.style.setProperty('--app-font-family', FONT_FAMILY_CSS[settings.fontFamily])
  root.style.setProperty('--app-zoom', String(zoom))
  // Chromium / WebView：zoom 缩放整页布局（含 Tauri）。
  // zoom>1 时若不缩小布局盒，height:100% 放大后会裁掉底部 composer。
  root.style.zoom = String(zoom)
  if (zoom === 1) {
    root.style.width = ''
    root.style.height = ''
  } else {
    root.style.width = `${100 / zoom}vw`
    root.style.height = `${100 / zoom}vh`
  }
}

/** Keep appearance tokens in sync with settings + system preference. */
export function startAppearanceSync(): () => void {
  applyAppearanceTheme()
  const onSettings = () => applyAppearanceTheme()
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const onSystem = () => {
    if (getAppSettings().appearance === 'system') applyAppearanceTheme()
  }
  const unsub = subscribeAppSettings(onSettings)
  mq.addEventListener('change', onSystem)
  return () => {
    unsub()
    mq.removeEventListener('change', onSystem)
  }
}

import { getAppSettings, subscribeAppSettings } from './app-settings'

function resolveTheme(appearance: 'light' | 'dark' | 'system'): 'light' | 'dark' {
  if (appearance === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return appearance
}

export function applyAppearanceTheme(): void {
  const theme = resolveTheme(getAppSettings().appearance)
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
}

/** Keep `data-theme` in sync with settings + system preference. */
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

// 壁纸主题：设置浮层 段的样式表（按界面区域拆出，入口见 ../wallpaper-theme-css.ts）。
import type { WallpaperTheme } from '../wallpaper-theme-shared'
import { scrollbarCss } from './scrollbar'

export function settingsCss(theme: WallpaperTheme): string {
  const { settings: s } = theme
  return `
.desk .modal-back:has(.settings-card) {
  background: ${s.backdrop};
}

.desk .settings-card {
  background-image: ${s.card};
  background-size: cover;
  background-position: center;
  color: ${s.ink};
  color-scheme: ${s.mode};
  border-radius: ${s.radius};
  box-shadow: ${s.shadow};
  backdrop-filter: ${s.blur};
  font-family: ${s.sans};
  --ink: ${s.ink};
  --ink-strong: ${s.ink};
  --ink-soft: ${s.muted};
  --hover: ${s.navHoverBg};
  --active: ${s.navActiveBg};
  --muted: ${s.muted};
  --faint: ${s.faint};
  --accent: ${s.accent};
  --surface: ${s.surface};
  --surface-muted: ${s.surfaceMuted};
  --border: ${s.border};
  --think-bg: ${s.surfaceMuted};
  --think-border: ${s.border};
  --think-fg: ${s.ink};
  --think-fg-soft: ${s.muted};
  --think-fg-faint: ${s.faint};
  --scrollbar-radius: ${theme.ui.radiusPill};
}

.desk .settings-card code,
.desk .settings-card pre {
  font-family: ${s.mono};
}

.desk .settings-card .settings-head,
.desk .settings-card .settings-nav,
.desk .settings-card .settings-content {
  background: transparent;
}

.desk .settings-card .settings-head {
  border-bottom-color: ${s.headLine};
}

.desk .settings-card .settings-nav {
  border-right-color: ${s.headLine};
}

.desk .settings-card .settings-nav button {
  color: ${s.muted};
  border-radius: ${s.navRadius};
}

.desk .settings-card .settings-nav button:hover {
  background: ${s.navHoverBg};
  color: ${s.ink};
}

.desk .settings-card .settings-nav button.on {
  background: ${s.navActiveBg};
  color: ${s.navActiveInk};
}

.desk .settings-card .settings-nav-group {
  color: ${s.faint};
}

.desk .settings-card .settings-close {
  color: ${s.faint};
}

.desk .settings-card .settings-row {
  border-bottom-color: ${s.rowLine};
}

.desk .settings-card .settings-row-label {
  color: ${s.ink};
}

.desk .settings-card .settings-row-note {
  color: ${s.faint};
}

/* Core dropdown triggers keep a transparent border in the base stylesheet.
   Without a visible edge they disappear into a themed card, especially the
   dark ones, so give them the theme's surface/border. */
.desk .settings-card .theme-select-trigger {
  border-color: ${s.border};
  background: ${s.surface};
  color: ${s.ink};
}

.desk .settings-card .theme-select-trigger:hover:not(:disabled) {
  border-color: ${s.accent};
}

.desk .settings-card.compact .settings-nav {
  background: transparent;
  border-bottom-color: ${s.headLine};
}

.desk .settings-card.compact .settings-nav button {
  background: ${s.navHoverBg};
  color: ${s.muted};
}

.desk .settings-card.compact .settings-nav button.on {
  background: ${s.navActiveBg};
  color: ${s.navActiveInk};
}

/* Core dropdown menus are portaled to <body>, outside the themed card, so
   they would otherwise keep the shell palette. :has(.settings-card) scopes
   these rules to the moment the themed settings surface is open. */
body:has(.settings-card) .theme-select-menu {
  background: ${s.surface};
  border-color: ${s.border};
  color: ${s.ink};
  color-scheme: ${s.mode};
  --ink: ${s.ink};
  --scrollbar-radius: ${theme.ui.radiusPill};
}

body:has(.settings-card) .theme-select-menu button:hover {
  background: ${s.surfaceMuted};
  color: ${s.ink};
}

body:has(.settings-card) .theme-select-menu button.on {
  background: ${s.navActiveBg};
  color: ${s.navActiveInk};
}
${scrollbarCss(':where(.desk .settings-card) *', s.ink)}
${scrollbarCss(':where(body:has(.settings-card) .theme-select-menu)', s.ink)}
`
}

/** The single entry point: one theme → the four gated sheets. */

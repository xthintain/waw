/**
 * Shared theme types and font stacks for the wallpaper plugin.
 *
 * Kept separate from the catalogue so the light and dark theme files can
 * import them without a cycle (the catalogue imports both families).
 */

export type ThemeMode = 'dark' | 'light'
export type WallpaperGroup = 'light' | 'deep' | 'local'

/** A theme's wallpaper treatment. `frame` must reference the shared image var. */
export interface ThemeWallpaper {
  frame: string
  blend: string
  frameColor: string
  titlebar: string
  nav: string
  chat: string
  blur: string
}

/** Colours and metrics for everything except the settings dialog and bubbles. */
export interface ThemeUi {
  ink: string
  inkStrong: string
  muted: string
  faint: string
  accent: string
  accentInk: string
  stop: string
  warn: string
  ok: string
  surface: string
  surfaceMuted: string
  panelBg: string
  border: string
  borderSoft: string
  hover: string
  active: string
  link: string
  codeBg: string
  codeInk: string
  codeRing: string
  inlineCodeBg: string
  inlineCodeInk: string
  tableLine: string
  tableHead: string
  chipBg: string
  chipLine: string
  chipInk: string
  runBg: string
  runLine: string
  cardRunBg: string
  cardRunLine: string
  cardDoneLine: string
  cardMark: string
  thinkBg: string
  thinkBgOpen: string
  thinkBorder: string
  thinkFg: string
  thinkFgSoft: string
  thinkFgFaint: string
  radiusChat: string
  radiusPanel: string
  radiusControl: string
  radiusPill: string
  shadowChat: string
  shadowPanel: string
  textShadow: string
  textShadowSoft: string
  hairline: string
}

export interface ThemeFonts {
  sans: string
  heading: string
  mono: string
  size: string
  line: string
  codeSize: string
  headWeight: string
  headTrack: string
  navTrack: string
}

/**
 * Bubbles stay transparent in every theme (the user's explicit requirement);
 * themes differ only in alignment, inset rule and rail strength.
 */
export interface ThemeBubbles {
  userMax: string
  userPad: string
  userShadow: string
  railOpacity: string
}

export interface ThemeSettings {
  mode: ThemeMode
  card: string
  blur: string
  ink: string
  muted: string
  faint: string
  accent: string
  surface: string
  surfaceMuted: string
  border: string
  radius: string
  shadow: string
  backdrop: string
  backdropBlur: string
  headLine: string
  rowLine: string
  navActiveBg: string
  navActiveInk: string
  navHoverBg: string
  navRadius: string
  textShadow: string
  sans: string
  mono: string
}

export interface WallpaperTheme {
  id: string
  label: string
  description: string
  /** Built-in wallpaper applied by the theme card ("套用主题"). */
  wallpaperId: string
  mode: ThemeMode
  wallpaper: ThemeWallpaper
  ui: ThemeUi
  fonts: ThemeFonts
  bubbles: ThemeBubbles
  settings: ThemeSettings
  /** Extra rules appended to the chrome sheet (e.g. uppercase headings). */
  extraCss?: string
}

/*
 * Windows ships the Google-named families ("Noto Sans SC" / "Noto Serif SC");
 * the "Noto … CJK SC" and "Source Han …" names are what Linux distributions
 * install. The CJK-named families must not sit first: Windows silently skips
 * them and lands on the next family, which for the serif stack was SimSun —
 * bitmap-hinted at 16px and the reason user bubbles looked wrong. Keep the
 * Google names first, the CJK names beside them for Linux, and Microsoft
 * YaHei UI as the last readable CJK sans before `sans-serif`.
 */
export const CJK_SANS =
  '"Noto Sans SC", "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif'
export const CJK_SERIF =
  '"Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", "SimSun", Georgia, serif'
export const MONO =
  '"JetBrains Mono", "Noto Sans Mono CJK SC", "Cascadia Mono", "Cascadia Code", ui-monospace, "Noto Sans SC", "Microsoft YaHei UI", monospace'

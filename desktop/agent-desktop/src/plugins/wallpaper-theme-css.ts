/**
 * CSS generation for the wallpaper plugin.
 *
 * The structure is written once; a theme only supplies values. Four sheets are
 * produced because the plugin exposes four independent switches (chrome /
 * bubbles / font / settings), and each sheet must be self-sufficient when the
 * others are off.
 *
 * The image itself is never embedded here: `wallpaperVarCss` writes it once to
 * `--waw-wallpaper-image`, and every theme's `frame` references that variable.
 */
import type { WallpaperTheme } from './wallpaper-themes'

export const THEME_VAR_KEY = 'wallpaper-theme-image'

/** One key per gated sheet, in injection order. */
export const THEME_KEYS = [
  'wallpaper-theme-chrome',
  'wallpaper-theme-bubbles',
  'wallpaper-theme-font',
  'wallpaper-theme-settings',
]

export interface ThemeSheets {
  chrome: string
  bubbles: string
  font: string
  settings: string
}

/** `url()` with a JSON-quoted string: safe for data:, https: and blob: URLs. */
export function wallpaperVarCss(url: string, fit = 'cover'): string {
  const size = fit === 'contain' ? 'contain' : fit === 'tile' ? '30vw auto' : 'cover'
  const repeat = fit === 'tile' ? 'repeat' : 'no-repeat'
  return `:root { --waw-wallpaper-image: url(${JSON.stringify(url)}); --waw-wallpaper-size: ${size}; --waw-wallpaper-repeat: ${repeat}; }`
}

function chromeCss(theme: WallpaperTheme): string {
  const { wallpaper: w, ui } = theme
  return `
.desk {
  background-image: ${w.frame};
  background-blend-mode: ${w.blend};
  background-size: var(--waw-wallpaper-size, cover);
  background-position: center;
  background-repeat: var(--waw-wallpaper-repeat, no-repeat);
  background-color: ${w.frameColor};
}

/* The wallpaper gallery is a plugin overlay, outside .chat-page/.settings-card.
   Scope the active theme's tokens to it explicitly so the theme strip, cards
   and selects do not stay a light island over a dark theme. */
.desk .modal.plugin-overlay:has(.wp-gallery) {
  background: ${ui.panelBg};
  color: ${ui.ink};
  color-scheme: ${theme.mode};
  border: 1px solid ${ui.borderSoft};
  --ink: ${ui.ink};
  --surface: ${ui.surface};
  --surface-muted: ${ui.surfaceMuted};
  --border: ${ui.border};
  --muted: ${ui.muted};
  --faint: ${ui.faint};
  --accent: ${ui.accent};
  --stop: ${ui.stop};
}

.desk .titlebar {
  background-color: transparent;
  background-image: ${w.titlebar};
}

.desk .nav {
  background-color: transparent;
  background-image: ${w.nav};
}

.desk .chat-page {
  background-color: transparent;
  background-image: ${w.chat};
  color: ${ui.ink};
  color-scheme: ${theme.mode};
  box-shadow: ${ui.shadowChat};
  border-radius: ${ui.radiusChat};
}

/* Host tokens: scoped to the themed panes only, never \`.desk\`, or the HITL and
   command dialogs (which inherit --surface) would turn dark-on-dark. */
.desk .nav,
.desk .chat-page,
.desk .focus-chat,
.desk .stage {
  --ink: ${ui.ink};
  --muted: ${ui.muted};
  --faint: ${ui.faint};
  --accent: ${ui.accent};
  --border: ${ui.border};
  --surface: ${ui.surface};
  --surface-muted: ${ui.surfaceMuted};
  --think-bg: ${ui.thinkBg};
  --think-bg-open: ${ui.thinkBgOpen};
  --think-border: ${ui.thinkBorder};
  --think-fg: ${ui.thinkFg};
  --think-fg-soft: ${ui.thinkFgSoft};
  --think-fg-faint: ${ui.thinkFgFaint};
}

/* ── focus mode ───────────────────────────────────────────────────────────
   The focus rail ships its own saturated gradient + aurora. With a wallpaper
   that is a second background competing with the image, and the hardcoded
   whites make the rail/stage boundary read as a cut. Replace both with the
   theme's translucent tints so the image continues across the whole shell. */
.desk .focus-body {
  background: transparent;
}

.desk .focus-chat {
  background-color: transparent;
  background-image: ${w.nav};
  color: ${ui.ink};
  color-scheme: ${theme.mode};
  box-shadow: inset -1px 0 0 ${ui.borderSoft};
  --f-ink: ${ui.ink};
  --f-muted: ${ui.muted};
  --f-faint: ${ui.faint};
  --f-line: ${ui.borderSoft};
}

.desk .focus-chat .focus-aurora {
  display: none;
}

.desk .focus-chat .focus-mark {
  background: ${ui.accent};
  color: ${ui.accentInk};
  box-shadow: 0 8px 20px -12px ${ui.border};
}

.desk .focus-chat .focus-mark .mark {
  color: ${ui.accentInk};
}

.desk .focus-chat .focus-mode-label,
.desk .focus-chat .slot small,
.desk .focus-chat .focus-hint-list li,
.desk .focus-chat .modes,
.desk .focus-chat .dock-gear {
  background: ${ui.surfaceMuted};
  box-shadow: inset 0 0 0 1px ${ui.borderSoft};
  color: ${ui.muted};
  backdrop-filter: none;
}

.desk .focus-chat .focus-thread {
  background: linear-gradient(180deg, transparent, ${ui.border}, transparent);
}

.desk .focus-chat .focus-note-dot,
.desk .focus-chat .focus-note:nth-of-type(2n) .focus-note-dot,
.desk .focus-chat .focus-note:nth-of-type(3n) .focus-note-dot {
  background: ${ui.accent};
  box-shadow: 0 0 0 3px ${ui.surfaceMuted};
}

.desk .focus-chat .focus-note p,
.desk .focus-chat .focus-note:nth-of-type(2n) p,
.desk .focus-chat .focus-note:nth-of-type(3n) p {
  background: ${ui.surface};
  box-shadow: inset 0 0 0 1px ${ui.borderSoft};
  color: ${ui.ink};
}

.desk .focus-chat .focus-note:hover p {
  background: ${ui.surfaceMuted};
  box-shadow: inset 0 0 0 1px ${ui.border};
}

.desk .focus-chat .stream {
  background: ${ui.surface};
  box-shadow:
    inset 0 0 0 1px ${ui.borderSoft},
    ${ui.shadowPanel};
  backdrop-filter: none;
  color: ${ui.muted};
}

.desk .focus-chat .ask {
  background: ${ui.surface};
  border-color: ${ui.border};
  border-radius: ${ui.radiusControl};
  box-shadow: ${ui.shadowPanel};
}

.desk .focus-chat .ask:focus-within {
  border-color: ${ui.accent};
  box-shadow:
    0 0 0 1px ${ui.accent},
    ${ui.shadowPanel};
}

.desk .focus-chat .ask textarea {
  color: ${ui.ink};
}

.desk .focus-chat .ask textarea::placeholder {
  color: ${ui.faint};
}

.desk .focus-chat .send {
  background: ${ui.accent};
  color: ${ui.accentInk};
}

.desk .focus-chat .send.is-stop {
  background: ${ui.stop};
  color: #fff;
}

.desk .focus-chat .modes button {
  color: ${ui.muted};
}

.desk .focus-chat .modes button.on {
  background: ${ui.accent};
  color: ${ui.accentInk};
  box-shadow: none;
}

.desk .focus-chat .focus-hint-keys kbd {
  background: ${ui.surface};
  box-shadow: inset 0 0 0 1px ${ui.borderSoft};
  color: ${ui.muted};
}

.desk .focus-chat .focus-live {
  background: ${ui.ok};
  box-shadow: 0 0 0 4px ${ui.surfaceMuted};
}

.desk .stage {
  background-color: transparent;
  background-image: ${w.chat};
  color: ${ui.ink};
  color-scheme: ${theme.mode};
  box-shadow: inset 1px 0 0 ${ui.borderSoft};
}

.desk .stage .tabs button {
  color: ${ui.muted};
}

.desk .stage .tabs button.on {
  color: ${ui.inkStrong};
}

.desk .stage .path,
.desk .stage .browser-chrome {
  color: ${ui.faint};
}

.desk .stage .diff .row {
  color: ${ui.ink};
}

.desk .stage .diff .ln {
  color: ${ui.faint};
}

.desk .stage .del {
  background: color-mix(in srgb, ${ui.stop} 12%, transparent);
}

.desk .stage .add {
  background: color-mix(in srgb, ${ui.ok} 12%, transparent);
}

.desk .stage .browser-page input,
.desk .stage .wire {
  background: ${ui.surfaceMuted};
  border: 1px solid ${ui.borderSoft};
  color: ${ui.ink};
}

.desk .stage .wire.accent {
  background: ${ui.surface};
  color: ${ui.accent};
}

.desk .stage .browser-page button {
  background: ${ui.accent};
  color: ${ui.accentInk};
}

.desk .titlebar,
.desk .nav {
  box-shadow: inset 0 -1px 0 ${ui.hairline};
  color: ${ui.ink};
}

/* Text shadow is cheap on the fixed titlebar but catastrophic on scroll
   surfaces: WebKitGTK re-rasterises every shadowed glyph when it enters the
   viewport, turning a 60 fps transcript into ~25 fps. Keep it only here. */
.desk .titlebar {
  text-shadow: ${ui.textShadowSoft};
}

.desk .nav {
  box-shadow: inset -1px 0 0 ${ui.hairline};
}

.desk .titlebar-title,
.desk .titlebar-btn {
  color: ${ui.ink};
}

.desk .titlebar-btn {
  color: ${ui.muted};
}

.desk .titlebar-btn:hover {
  background: ${ui.hover};
  color: ${ui.inkStrong};
}

.desk .titlebar-btn:active {
  background: ${ui.active};
}

.desk .titlebar-btn-close:hover {
  background: ${ui.stop};
  color: #fff;
}

/* The core's own layer + scrim would paint the image a second time, with a
   different crop, over the theme's translucent tint. */
.desk .chat-page .chat-bg,
.desk .chat-page .chat-scrim {
  display: none;
}

/* Focus mode's stage now uses the same translucent wallpaper tint as the
   chat pane (see the focus section above), so it must not be made opaque. */

/* ── sidebar ─────────────────────────────────────────────────────────── */
.desk .nav .group-name,
.desk .nav .group-name-text,
.desk .nav .row,
.desk .nav .row.on,
.desk .nav .row-title,
.desk .nav .project-head,
.desk .nav .row-main {
  color: ${ui.ink};
}

.desk .nav .group-where,
.desk .nav .row .sub,
.desk .nav .empty-hint,
.desk .nav .arrange-trigger,
.desk .nav .row-run {
  color: ${ui.muted};
}

.desk .nav .row-run-label,
.desk .nav .row-run-time {
  color: ${ui.muted};
}

.desk .nav .row:hover,
.desk .nav .group.project-head:hover,
.desk .nav .arrange-trigger:hover,
.desk .nav .dock-gear:hover {
  background: ${ui.hover};
  color: ${ui.inkStrong};
}

.desk .nav .row.on {
  background: ${ui.active};
}

.desk .nav .modes {
  background: ${ui.surfaceMuted};
  box-shadow: inset 0 0 0 1px ${ui.borderSoft};
}

.desk .nav .modes button {
  color: ${ui.muted};
}

.desk .nav .modes button.on {
  background: ${ui.surface};
  color: ${ui.inkStrong};
}

.desk .nav .acts button,
.desk .nav .dock-gear,
.desk .nav .item-acts button {
  color: ${ui.muted};
}

.desk .nav .item-acts button:hover {
  background: ${ui.hover};
  color: ${ui.inkStrong};
}

.desk .nav .mark {
  color: ${ui.inkStrong};
  filter: drop-shadow(0 3px 10px rgba(0, 0, 0, .35));
}

.desk .nav .pin-dot {
  background: ${ui.accent};
}

/* ── chat typography surfaces ────────────────────────────────────────── */
.desk .chat-page .who strong {
  color: ${ui.inkStrong};
}

.desk .chat-page .who span {
  color: ${ui.muted};
}

.desk .chat-page .ctx-line,
.desk .chat-page .ctx-line-cap,
.desk .chat-page .ctx-line-rate {
  color: ${ui.faint};
}

.desk .chat-page .ctx-line-used {
  color: ${ui.ink};
}

.desk .chat-page .ctx-line[data-level='high'] .ctx-line-used {
  color: ${ui.warn};
}

.desk .chat-page .prose,
.desk .chat-page .markdown-body {
  color: ${ui.ink};
}

.desk .chat-page .markdown-body a {
  color: ${ui.link};
}

.desk .chat-page .markdown-body blockquote {
  border-left-color: ${ui.border};
  color: ${ui.muted};
}

.desk .chat-page .markdown-body pre {
  background: ${ui.codeBg};
  color: ${ui.codeInk};
  box-shadow: inset 0 0 0 1px ${ui.codeRing};
}

.desk .chat-page .md-inline-code {
  background: ${ui.inlineCodeBg};
  color: ${ui.inlineCodeInk};
}

.desk .chat-page .markdown-body th,
.desk .chat-page .markdown-body td {
  border-color: ${ui.tableLine};
}

.desk .chat-page .markdown-body th {
  background: ${ui.tableHead};
}

.desk .chat-page .md-expand {
  background: ${ui.chipBg};
  border-color: ${ui.chipLine};
  color: ${ui.chipInk};
}

.desk .chat-page .stream-caret {
  color: ${ui.accent};
}

/* ── status, composer, tools, thinking ───────────────────────────────── */
.desk .chat-page .run-status {
  background: ${ui.panelBg};
  border-color: ${ui.borderSoft};
  color: ${ui.muted};
}

.desk .chat-page .run-status-label {
  color: ${ui.inkStrong};
}

.desk .chat-page .run-status-step,
.desk .chat-page .run-status-time,
.desk .chat-page .run-status-arrow {
  color: ${ui.muted};
}

.desk .chat-page .log-jump {
  background: ${ui.surface};
  color: ${ui.ink};
  border-color: ${ui.border};
  box-shadow: 0 0 0 1px ${ui.borderSoft}, ${ui.shadowPanel};
}

.desk .chat-page .log-jump:hover {
  border-color: ${ui.accent};
  background: ${ui.surfaceMuted};
  color: ${ui.inkStrong};
}

.desk .chat-page .ask {
  background: ${ui.surface};
  box-shadow: 0 0 0 1px ${ui.border}, ${ui.shadowChat};
  backdrop-filter: ${w.blur};
}

.desk .chat-page .ask textarea {
  color: ${ui.ink};
}

.desk .chat-page .ask textarea::placeholder {
  color: ${ui.faint};
}

.desk .chat-page .slash-suggest {
  background: ${ui.surface};
  box-shadow: ${ui.shadowPanel}, 0 0 0 1px ${ui.border};
  color: ${ui.ink};
}

.desk .chat-page .slash-suggest button {
  color: ${ui.ink};
}

.desk .chat-page .slash-suggest button:hover {
  background: ${ui.hover};
}

.desk .chat-page .slash-suggest span {
  color: ${ui.faint};
}

.desk .chat-page .send {
  background: ${ui.accent};
  color: ${ui.accentInk};
}

.desk .chat-page .send.is-stop {
  background: ${ui.stop};
  color: #fff;
}

.desk .chat-page .reasoning-picker-trigger,
.desk .chat-page .model-picker-trigger {
  background: ${ui.surfaceMuted};
  color: ${ui.ink};
}

.desk .chat-page .tool-batch {
  background: ${ui.panelBg};
  border-color: ${ui.borderSoft};
  box-shadow: none;
}

.desk .chat-page .tool-batch-head:hover,
.desk .chat-page .think-batch-head:hover,
.desk .chat-page .think-card-head:hover {
  background: ${ui.hover};
}

.desk .chat-page .tool-batch-mark {
  color: ${ui.cardMark};
}

.desk .chat-page .tool-batch-label {
  color: ${ui.ink};
}

.desk .chat-page .tool-batch-meta {
  color: ${ui.muted};
}

.desk .chat-page .tool-card {
  background: ${ui.panelBg};
  border-color: ${ui.borderSoft};
  box-shadow: none;
  border-radius: ${ui.radiusPanel};
}

.desk .chat-page .tool-card-action,
.desk .chat-page .tool-card-name {
  color: ${ui.inkStrong};
}

.desk .chat-page .tool-card-name {
  color: ${ui.muted};
}

.desk .chat-page .tool-card-cmd,
.desk .chat-page .tool-card-meta {
  color: ${ui.muted};
}

.desk .chat-page .tool-pre {
  background: ${ui.codeBg};
  color: ${ui.codeInk};
  box-shadow: inset 0 0 0 1px ${ui.codeRing};
}

.desk .chat-page .tool-chevron {
  background: ${ui.surfaceMuted};
  color: ${ui.muted};
}

.desk .chat-page .tool-card-head:hover .tool-chevron,
.desk .chat-page .tool-batch-head:hover .tool-chevron {
  background: ${ui.hover};
  color: ${ui.inkStrong};
}

.desk .chat-page .tool-card-body {
  border-top-color: ${ui.borderSoft};
}

.desk .chat-page .tool-block-toggle,
.desk .chat-page .tool-running-hint {
  color: ${ui.muted};
}

.desk .chat-page .think-batch {
  background: ${ui.thinkBg};
  border-color: ${ui.thinkBorder};
  border-radius: ${ui.radiusPanel};
}

.desk .chat-page .think-card {
  background: transparent;
}

.desk .chat-page .think-batch-head,
.desk .chat-page .think-card-title {
  color: ${ui.thinkFg};
}

.desk .chat-page .think-batch-meta,
.desk .chat-page .think-card-time,
.desk .chat-page .think-card-preview {
  color: ${ui.thinkFgSoft};
}

.desk .chat-page .think-card-chevron {
  color: ${ui.thinkFgFaint};
}
${theme.extraCss ?? ''}
`
}

function bubblesCss(theme: WallpaperTheme): string {
  const { bubbles: b } = theme
  return `
.desk .chat-page .user {
  background: transparent;
  box-shadow: ${b.userShadow};
  border-radius: 0;
  padding: ${b.userPad};
}

/* The width cap rides on the turn wrapper, NOT the <p>: .user-turn is a
   flex item of the definite-width .log, so the percentage resolves there.
   Putting it back on .user (as this sheet once did) re-introduces a
   percentage max-width inside .user-turn's shrink-to-fit width, which
   WebKitGTK resolves as 0 — every CJK glyph wrapped onto its own line. */
.desk .chat-page .user-turn {
  max-width: ${b.userMax};
}

.desk .chat-page .user-turn .user {
  max-width: none;
}

.desk .chat-page .response,
.desk .chat-page .response-body {
  background: transparent;
  box-shadow: none;
  border-color: transparent;
}

.desk .chat-page .response-body-rail {
  opacity: ${b.railOpacity};
}
`
}

function fontCss(theme: WallpaperTheme): string {
  const { fonts: f } = theme
  return `
.desk .nav,
.desk .chat-page {
  font-family: ${f.sans};
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

.desk .chat-page .markdown-body,
.desk .chat-page .user {
  font-size: ${f.size};
  line-height: ${f.line};
}

.desk .chat-page .markdown-body h1,
.desk .chat-page .markdown-body h2,
.desk .chat-page .markdown-body h3,
.desk .chat-page .who strong {
  font-family: ${f.heading};
  font-weight: ${f.headWeight};
  letter-spacing: ${f.headTrack};
}

.desk .chat-page .markdown-body pre,
.desk .chat-page .markdown-body code,
.desk .chat-page .md-inline-code,
.desk .chat-page .tool-pre {
  font-family: ${f.mono};
  font-size: ${f.codeSize};
}

.desk .nav .group-name,
.desk .nav .row-title {
  letter-spacing: ${f.navTrack};
}
`
}

function settingsCss(theme: WallpaperTheme): string {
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
}

body:has(.settings-card) .theme-select-menu button:hover {
  background: ${s.surfaceMuted};
  color: ${s.ink};
}

body:has(.settings-card) .theme-select-menu button.on {
  background: ${s.navActiveBg};
  color: ${s.navActiveInk};
}
`
}

/** The single entry point: one theme → the four gated sheets. */
export function themeCss(theme: WallpaperTheme): ThemeSheets {
  return {
    chrome: chromeCss(theme),
    bubbles: bubblesCss(theme),
    font: fontCss(theme),
    settings: settingsCss(theme),
  }
}

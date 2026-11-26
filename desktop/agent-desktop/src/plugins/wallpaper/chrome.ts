// 壁纸主题：主壳（titlebar / 侧栏 / 聊天 / 专注模式） 段的样式表（按界面区域拆出，入口见 ../wallpaper-theme-css.ts）。
import type { WallpaperTheme } from '../wallpaper-theme-shared'
import { deltaTint, scaleTintAlpha, tintScaleForScrim, type ScrimLevel } from './tint'

export function chromeCss(theme: WallpaperTheme, scrim: ScrimLevel = 'mid'): string {
  const { wallpaper: w, ui } = theme
  // The chat pane's wash follows 背景遮罩 (见 ./tint.ts)：主题开启时 core 的
  // `.chat-bg` / `.chat-scrim` 被隐藏，这个开关必须继续决定壁纸在聊天页里露多少；
  // 同时 `.desk` 的 frame 洗色已经在该面板下面，两层会相乘，所以这里给出的是
  // 叠在 frame 之上的增量，而不是主题数据里写的总量。
  const chatTint = deltaTint(w.frame, scaleTintAlpha(w.chat, tintScaleForScrim(scrim)))
  return `
.desk {
  background-image: ${w.frame};
  background-blend-mode: ${w.blend};
  background-size: var(--waw-wallpaper-size, cover);
  background-position: center;
  background-repeat: var(--waw-wallpaper-repeat, no-repeat);
  background-color: ${w.frameColor};
  color: ${ui.ink};
  color-scheme: ${theme.mode};
  /* Host tokens live on .desk, not on each pane: dialogs, the command palette,
     HITL, the node tree and the task/parallel panels are direct children of
     .desk, and the app styles them with these tokens. A new overlay that uses
     tokens is therefore themed without a selector of its own. */
  --ink: ${ui.ink};
  --ink-strong: ${ui.inkStrong};
  /* Between ink and muted: the app's default #3a4250 in a light theme. */
  --ink-soft: color-mix(in srgb, ${ui.ink} 82%, ${ui.muted});
  --muted: ${ui.muted};
  --faint: ${ui.faint};
  --accent: ${ui.accent};
  --ok: ${ui.ok};
  --danger: ${ui.stop};
  --hover: ${ui.hover};
  --active: ${ui.active};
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
  background-image: ${chatTint};
  color: ${ui.ink};
  color-scheme: ${theme.mode};
  box-shadow: ${ui.shadowChat};
  border-radius: ${ui.radiusChat};
}

/* ── overlays ────────────────────────────────────────────────────────────
   Everything that covers the shell rather than living in it. They already get
   the theme's tokens from .desk; these rules settle the material (a translucent
   panel over the wallpaper, the same hairline and shadow as the panes). */
.desk .modal,
.desk .palette,
.desk .bgt-panel,
.desk .parallel-panel {
  background-color: ${ui.panelBg};
  color: ${ui.ink};
  border: 1px solid ${ui.borderSoft};
  border-radius: ${ui.radiusChat};
  box-shadow: ${ui.shadowChat};
  backdrop-filter: ${w.blur};
}

/* The node tree is a full-height column (panel) or a full-screen layer; a
   border ring would draw a box around the viewport, so only its fill and text
   are themed here. Its own rules keep the lane/hairline colours. */
.desk .nodetree {
  background-color: ${ui.panelBg};
  color: ${ui.ink};
}

.desk .btn.solid:not(:disabled) {
  color: ${ui.accentInk};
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

/* The focus stage keeps the full theme tint: diff rows and console lines need
   the most wash the theme has, not the chat page's lighter read. */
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
.desk .nav .dock-gear {
  color: ${ui.muted};
}

/* No filter here. A drop-shadow on a currentColor SVG puts the icon in its
   own offscreen layer; WebKitGTK re-rasterises that layer on every partial
   repaint (hovering the sidebar is enough) and paints a black, blurred version
   of the mark for a frame. inkStrong already carries the contrast. */
.desk .nav .mark {
  color: ${ui.inkStrong};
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

.desk .chat-page .tool-batch-name {
  color: ${ui.cardMark};
}

.desk .chat-page .tool-batch-desc {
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

.desk .chat-page .b-state,
.desk .chat-page .b-desc {
  color: ${ui.inkStrong};
}

.desk .chat-page .b-name,
.desk .chat-page .b-target,
.desk .chat-page .b-time {
  color: ${ui.muted};
}

.desk .chat-page .b-caret,
.desk .chat-page .b-stop-label {
  color: ${ui.muted};
}

.desk .chat-page .b-think {
  background: ${ui.thinkBg};
  border-left-color: ${ui.thinkBorder};
  color: ${ui.thinkFg};
}

.desk .chat-page .b-out {
  background: ${ui.codeBg};
  color: ${ui.codeInk};
}

.desk .chat-page .b-dot {
  background: ${ui.panelBg};
  border-color: ${ui.borderSoft};
}

.desk .chat-page .b-switch {
  background: ${ui.surfaceMuted};
}

.desk .chat-page .b-switch button.on {
  background: ${ui.panelBg};
  color: ${ui.inkStrong};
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

.desk .chat-page .block-tail {
  border-top-color: ${ui.borderSoft};
  color: ${ui.muted};
}

.desk .chat-page .block-tail:hover {
  background: ${ui.hover};
  color: ${ui.inkStrong};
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

// 壁纸主题：主壳（titlebar / 侧栏 / 聊天 / 专注模式） 段的样式表（按界面区域拆出，入口见 ../wallpaper-theme-css.ts）。
import { extractFrameLayers } from '../wallpaper-opacity'
import type { WallpaperTheme } from '../wallpaper-theme-shared'
import { scrollbarCss } from './scrollbar'

export function chromeCss(theme: WallpaperTheme): string {
  const { wallpaper: w, ui } = theme
  const frameLayers = extractFrameLayers(w.frame, w.blend)
  return `
.desk {
  position: relative;
  isolation: isolate;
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
  --accent-ink: ${ui.accentInk};
  --ok: ${ui.ok};
  --warn: ${ui.warn};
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
  --scrollbar-radius: ${ui.radiusPill};
}

/* Two-layer backdrop inside the isolated .desk stacking context:
   - ::before paints the wallpaper artwork (plus any non-normal blend pass such
     as NOIR's saturation filter), scaled by --waw-wp-img-opacity (0..1).
   - ::after paints the theme's frame wash gradient, scaled independently by
     --waw-wp-wash-scale (0..1).
   Vars update once on slider commit (not per drag frame), avoiding WebKitGTK
   full-viewport re-compositing overhead. */
.desk::before {
  content: '';
  position: fixed;
  inset: 0;
  z-index: -2;
  pointer-events: none;
  background-image: ${frameLayers.image};
  background-blend-mode: ${frameLayers.imageBlend};
  background-size: var(--waw-wallpaper-size, cover);
  background-position: center;
  background-repeat: var(--waw-wallpaper-repeat, no-repeat);
  opacity: var(--waw-wp-img-opacity, 1);
}

.desk::after {
  content: '';
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-image: ${frameLayers.wash};
  opacity: var(--waw-wp-wash-scale, 1);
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
  position: relative;
  isolation: isolate;
  background-color: transparent;
  background-image: none;
  color: ${ui.ink};
  color-scheme: ${theme.mode};
  box-shadow: ${ui.shadowChat};
  border-radius: ${ui.radiusChat};
}

.desk .chat-page::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  border-radius: inherit;
  background-image: ${w.chat};
  opacity: var(--waw-wp-wash-scale, 1);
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

/* HITL confirmation card over wallpaper: denser frosted surface, crisp edge
   highlight, and theme-matched code block so destructive approvals read cleanly
   against busy artwork in both light and dark themes. */
.desk .hitl-back {
  background: ${theme.mode === 'dark' ? 'rgba(4, 6, 12, 0.56)' : 'rgba(18, 22, 30, 0.34)'};
  backdrop-filter: blur(8px);
}

.desk .modal.hitl-modal {
  background-color: color-mix(in srgb, ${ui.surface} 94%, ${ui.panelBg});
  border: 1px solid ${ui.border};
  border-radius: 18px;
  box-shadow:
    0 26px 68px rgba(0, 0, 0, ${theme.mode === 'dark' ? '0.52' : '0.18'}),
    inset 0 1px 0 ${theme.mode === 'dark' ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.72)'};
  backdrop-filter: ${w.blur};
}

.desk .hitl-modal .hitl-code-card {
  background: ${ui.codeBg};
  border-color: ${ui.codeRing};
}

.desk .hitl-modal .hitl-code-head {
  border-bottom-color: ${ui.codeRing};
  color: ${ui.muted};
}

.desk .hitl-modal .hitl-code-copy {
  background: ${ui.surfaceMuted};
  border-color: ${ui.borderSoft};
  color: ${ui.muted};
}

.desk .hitl-modal .hitl-code-copy:hover {
  border-color: ${ui.accent};
  color: ${ui.accent};
}

.desk .hitl-modal .hitl-code {
  color: ${ui.codeInk};
}

.desk .hitl-modal .hitl-foot {
  background: color-mix(in srgb, ${ui.surfaceMuted} 68%, transparent);
  border-top-color: ${ui.borderSoft};
}

.desk .hitl-modal .hitl-btn-deny {
  background: ${ui.surface};
  border-color: ${ui.border};
  color: ${ui.ink};
}

.desk .hitl-modal .hitl-btn-deny:hover:not(:disabled) {
  background: ${ui.hover};
  color: ${ui.inkStrong};
}

.desk .hitl-modal .hitl-btn-allow {
  background: ${ui.accent};
  color: ${ui.accentInk};
}

.desk .hitl-modal .hitl-btn-allow.is-danger {
  background: ${ui.stop};
  color: #fff;
}

/* The node tree is a full-height column (panel) or a full-screen layer; a
   border ring would draw a box around the viewport, so only its fill and text
   are themed here. Its own rules keep the lane/hairline colours. */
.desk .nodetree {
  background-color: ${ui.panelBg};
  color: ${ui.ink};
}

.desk .nodetree-panel {
  border-left-color: ${ui.hairline};
}

.desk .nodetree-full {
  background-color: transparent;
  background-image: ${w.chat};
  /* Only the full-screen layer blurs: the panel variant is the containing
     block for the merge sheet's fixed backdrop, and a filter there would
     trap that backdrop inside the 320-480px column. */
  backdrop-filter: ${w.blur};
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
  background-image: linear-gradient(90deg, ${ui.surfaceMuted} 0%, transparent 100%);
  color: ${ui.ink};
  color-scheme: ${theme.mode};
  box-shadow: none;
  --f-ink: ${ui.ink};
  --f-muted: ${ui.muted};
  --f-faint: ${ui.faint};
  --f-line: ${ui.borderSoft};
}

.desk .focus-chat .focus-aurora {
  display: none;
}

.desk .focus-chat .focus-mode-label,
.desk .focus-chat .slot small,
.desk .focus-chat .focus-hint-list li,
.desk .focus-chat .modes,
.desk .focus-chat .dock-settings {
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
  position: relative;
  isolation: isolate;
  background-color: transparent;
  background-image: none;
  color: ${ui.ink};
  color-scheme: ${theme.mode};
  box-shadow: none;
}

.desk .stage::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-image: ${w.chat};
  opacity: var(--waw-wp-wash-scale, 1);
}

.desk .stage .tabs button {
  color: ${ui.muted};
}

.desk .stage .tabs button.on {
  color: ${ui.inkStrong};
}

.desk .stage .tabs button.on::after {
  background: ${ui.inkStrong};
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
.desk .nav .dock-settings:hover {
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
.desk .nav .dock-settings {
  color: ${ui.muted};
}

/* 侧栏品牌位是 accent 蒙版（public/waw-mark.png），颜色由 --accent 决定，
   这里不需要再设 color。仍然不加 filter/投影：任何给品牌位加滤镜的写法都会
   让它进独立合成层，WebKitGTK 在局部重绘时会闪一帧黑块。 */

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

.desk .markdown-body pre,
.desk .chat-page .b-out,
.desk .chat-page .tool-pre,
.desk .hitl-modal .hitl-code {
  --scrollbar-ink: ${ui.codeInk};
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

.desk .chat-page .ctx-compacting {
  background: color-mix(in srgb, ${ui.surface} 92%, ${ui.accent} 8%);
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, ${ui.accent} 42%, ${ui.border}),
    ${ui.shadowPanel};
  backdrop-filter: ${w.blur};
  color: ${ui.ink};
}

.desk .chat-page .ctx-compacting.is-done {
  background: color-mix(in srgb, ${ui.surface} 92%, ${ui.ok} 8%);
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, ${ui.ok} 42%, ${ui.border}),
    ${ui.shadowPanel};
}

.desk .chat-page .compact-card {
  background: color-mix(in srgb, ${ui.surface} 90%, ${ui.ok} 4%);
  border-color: color-mix(in srgb, ${ui.ok} 28%, ${ui.border});
  box-shadow: ${ui.shadowPanel};
  backdrop-filter: ${w.blur};
}

.desk .chat-page .compact-card[data-tone='warn'] {
  background: color-mix(in srgb, ${ui.surface} 90%, ${ui.warn} 6%);
  border-color: color-mix(in srgb, ${ui.warn} 38%, ${ui.border});
}

.desk .chat-page .compact-card-title,
.desk .chat-page .cf-after,
.desk .chat-page .compact-detail-grid dd {
  color: ${ui.inkStrong};
}

.desk .chat-page .compact-card-mode,
.desk .chat-page .compact-chip {
  background: color-mix(in srgb, ${ui.panelBg} 88%, transparent);
  border-color: ${ui.borderSoft};
  color: ${ui.muted};
}

.desk .chat-page .compact-chip-archive {
  border-color: color-mix(in srgb, ${ui.accent} 34%, ${ui.borderSoft});
  background: color-mix(in srgb, ${ui.panelBg} 84%, ${ui.accent} 8%);
  color: ${ui.ink};
}

.desk .chat-page .compact-chip-archive code {
  color: ${ui.accent};
  background: color-mix(in srgb, ${ui.accent} 14%, transparent);
}

.desk .chat-page .compact-card-detail {
  border-top-color: ${ui.borderSoft};
  background: color-mix(in srgb, ${ui.panelBg} 70%, transparent);
}

.desk .chat-page .run-status-label {
  color: ${ui.inkStrong};
}

.desk .chat-page .run-status-spin {
  background-color: ${ui.accent};
}

.desk .chat-page .run-status-step {
  color: ${ui.ink};
}

.desk .chat-page .run-status-step-time,
.desk .chat-page .run-status-time {
  color: ${ui.muted};
}

.desk .chat-page .run-status-steps-btn {
  background: ${ui.chipBg};
  border-color: ${ui.chipLine};
  color: ${ui.chipInk};
}

.desk .chat-page .run-status-drawer {
  background: ${ui.panelBg};
  border-color: ${ui.borderSoft};
  color: ${ui.ink};
  box-shadow: ${ui.shadowPanel};
  backdrop-filter: ${w.blur};
}

.desk .chat-page .run-status-drawer-item {
  color: ${ui.muted};
}

.desk .chat-page .run-status-drawer-item[data-current='1'] {
  background: ${ui.surfaceMuted};
  color: ${ui.inkStrong};
}

.desk .chat-page .run-status-drawer-idx,
.desk .chat-page .run-status-drawer-time {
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

.desk .chat-page .tool-batch:not([data-style='ambient']) {
  background: ${ui.panelBg};
  border-color: ${ui.borderSoft};
  box-shadow: none;
}

.desk .chat-page .tool-batch[data-style='ambient'] {
  background: transparent;
  border: 0;
  border-color: transparent;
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

.desk .chat-page .tool-card:not(.card-ambient) {
  background: ${ui.panelBg};
  border-color: ${ui.borderSoft};
  box-shadow: none;
  border-radius: ${ui.radiusPanel};
}

.desk .chat-page .tool-card.card-ambient {
  background: transparent;
  border: 0;
  border-color: transparent;
  box-shadow: none;
  border-radius: 7px;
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

.desk .chat-page .think-batch:not([data-style='ambient']) {
  background: ${ui.thinkBg};
  border-color: ${ui.thinkBorder};
  border-radius: ${ui.radiusPanel};
}

.desk .chat-page .think-batch[data-style='ambient'],
.desk .chat-page .think-card[data-style='ambient'] {
  background: color-mix(in srgb, ${ui.thinkBg} 52%, transparent);
  border: 0;
  border-left: 2px solid color-mix(in srgb, ${ui.thinkBorder} 85%, transparent);
  box-shadow: none;
  border-radius: 0 8px 8px 0;
}

.desk .chat-page .think-card:not([data-style='ambient']) {
  background: transparent;
}

.desk .chat-page .think-batch-head,
.desk .chat-page .think-card-title {
  color: ${ui.thinkFg};
}

.desk .chat-page .think-batch[data-style='ambient'] .think-batch-head,
.desk .chat-page .think-batch[data-style='ambient'] .think-batch-label,
.desk .chat-page .think-card[data-style='ambient'] .think-card-title {
  color: ${ui.muted};
}

.desk .chat-page .think-batch-meta,
.desk .chat-page .think-card-time,
.desk .chat-page .think-card-preview {
  color: ${ui.thinkFgSoft};
}

.desk .chat-page .think-card[data-style='ambient'] .think-card-preview {
  color: ${ui.ink};
}

.desk .chat-page .think-card[data-style='ambient'] .think-card-time,
.desk .chat-page .think-card[data-style='ambient'] .think-card-chevron {
  color: ${ui.faint};
}

.desk .chat-page .think-card[data-style='ambient'] .think-card-body {
  background: color-mix(in srgb, ${ui.surfaceMuted} 65%, transparent);
  border-left-color: ${ui.borderSoft};
  color: ${ui.ink};
}

.desk .chat-page .think-card-chevron {
  color: ${ui.thinkFgFaint};
}

/* ── ambient tool & thinking cards over wallpaper ─────────────────────── */
.desk .chat-page .tool-batch[data-style='ambient'] .tool-chevron,
.desk .chat-page .tool-batch[data-style='ambient'] .tool-batch-head:hover .tool-chevron,
.desk .chat-page .think-batch[data-style='ambient'] .tool-chevron,
.desk .chat-page .think-batch[data-style='ambient'] .think-batch-head:hover .tool-chevron {
  background: transparent;
  color: ${ui.faint};
}

.desk .chat-page .tool-batch[data-style='ambient'] .tool-batch-head:hover .tool-chevron,
.desk .chat-page .think-batch[data-style='ambient'] .think-batch-head:hover .tool-chevron {
  color: ${ui.ink};
}

.desk .chat-page .tool-batch[data-style='ambient'] .tool-batch-name,
.desk .chat-page .tool-card.card-ambient .ta-name {
  color: ${ui.muted};
}

.desk .chat-page .tool-batch[data-style='ambient'] .tool-batch-desc,
.desk .chat-page .tool-card.card-ambient .ta-desc {
  color: ${ui.ink};
}

.desk .chat-page .tool-batch[data-style='ambient'] .tool-batch-more {
  background: color-mix(in srgb, ${ui.surfaceMuted} 65%, transparent);
  color: ${ui.muted};
}

.desk .chat-page .tool-batch[data-style='ambient'] .tool-badge {
  background: transparent;
}

.desk .chat-page .tool-batch[data-style='ambient'] .tool-batch-body,
.desk .chat-page .think-batch[data-style='ambient'] .think-batch-body {
  border-left-color: ${ui.borderSoft};
}

.desk .chat-page .tool-card.card-ambient .ta-toggle:hover {
  background: ${ui.hover};
}

.desk .chat-page .tool-card.card-ambient .ta-body {
  background: color-mix(in srgb, ${ui.surfaceMuted} 60%, transparent);
  color: ${ui.ink};
}

.desk .chat-page .tool-card.card-ambient .tool-think {
  background: transparent;
  border-left-color: ${ui.borderSoft};
}

.desk .chat-page .tool-card.card-ambient .tool-think-label {
  color: ${ui.muted};
}

.desk .chat-page .tool-card.card-ambient .tool-think-text {
  color: ${ui.ink};
}

.desk .chat-page .tool-batch[data-style='ambient'] .block-tail,
.desk .chat-page .think-batch[data-style='ambient'] .block-tail,
.desk .chat-page .think-card[data-style='ambient'] .block-tail {
  border-top: 0;
  border-top-color: transparent;
  background: transparent;
  color: ${ui.faint};
}

.desk .chat-page .tool-batch[data-style='ambient'] .block-tail:hover,
.desk .chat-page .think-batch[data-style='ambient'] .block-tail:hover,
.desk .chat-page .think-card[data-style='ambient'] .block-tail:hover {
  background: ${ui.hover};
  color: ${ui.inkStrong};
}

/* ── scrollbars ──────────────────────────────────────────────────────────
   Reset legacy 'scrollbar-width: thin' on Chromium/WebKit so ::-webkit-scrollbar
   applies even against older shell binaries, while keeping higher-specificity
   'scrollbar-width: none' rules (e.g. .focus-body .console-scroll) intact. */
@supports selector(::-webkit-scrollbar) {
  :where(.desk) .side-pane-list,
  :where(.desk) .design-tree-scroll,
  :where(.desk) .design-detail-scroll,
  :where(.desk) .console-scroll {
    scrollbar-width: auto;
  }
}
${scrollbarCss(':where(.desk) *', ui.ink)}
${scrollbarCss(':where(body:has(.desk) > .row-menu)', ui.ink)}
${theme.extraCss ?? ''}
`
}

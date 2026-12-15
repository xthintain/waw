/**
 * Stylesheet for the wallpaper plugin's own UI.
 *
 * Extracted from the entry (`wallpaper/entry.mjs`) to keep that file below the repo's
 * size limit. Pure string: safe for the host-side (Node) evaluation too.
 */
export const WALLPAPER_CSS = `
.wp-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.wp-btn { transition: background .15s ease, border-color .15s ease; }
.wp-btn:hover:not(:disabled) { border-color: var(--accent, #2F6FED); }

.wp-card-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}
.wp-card {
  display: block;
  width: 100%;
  padding: 0;
  border-radius: 11px;
  overflow: hidden;
  background: var(--surface, #fff);
  color: inherit;
  cursor: pointer;
  text-align: left;
  transition: box-shadow .16s ease, transform .16s ease;
}
.wp-card:hover { transform: translateY(-1px); box-shadow: 0 4px 14px rgb(28 33 43 / .10); }
.wp-card:focus-visible { outline: 2px solid var(--accent, #2F6FED); outline-offset: 2px; }
.wp-card-media { transition: transform .22s ease; }
.wp-card:hover .wp-card-media { transform: scale(1.015); }
.wp-card-meta { padding: 9px 10px 10px; }
.wp-card-title { display: flex; align-items: center; gap: 5px; min-width: 0; }
.wp-card-title-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
  color: inherit;
}
.wp-card-hint {
  margin-top: 1px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--muted, #6b7280);
}
.wp-theme-dot { flex: none; width: 7px; height: 7px; border-radius: 999px; display: inline-block; }

.wp-card-tools { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 0 1px; }
.wp-theme-label { flex: none; font-size: 11px; color: var(--faint, #8b95a1); }

/* Themed select shell: the OS arrow is removed so the caret can follow
   currentColor. In the settings page the surrounding theme card supplies
   --surface/--border/--muted; in the gallery overlay the fallbacks keep the
   light plugin palette. */
.wp-select {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
}
/* ThemeSelect (app dropdown) inherits the card's compact type scale. */
.wp-select .theme-select {
  width: 100%;
  min-width: 0;
}
.wp-select .theme-select-trigger {
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border, #e3e8ef);
  background: var(--surface, #fff);
  color: inherit;
  font-size: 11.5px;
}
.wp-select .theme-select-trigger:hover:not(:disabled) {
  border-color: var(--accent, #2F6FED);
}
.wp-select-default { flex: none; }
.wp-theme-select { flex: 1; }
.wp-group-theme { flex: none; min-width: 0; max-width: 62%; }

.wp-card-remove {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 22px;
  height: 22px;
  border-radius: 11px;
  border: none;
  background: rgba(15, 23, 42, .62);
  color: #fff;
  font-size: 13px;
  line-height: 20px;
  cursor: pointer;
}
.wp-card-remove:hover { background: #b42318; }

.wp-group { margin-top: 18px; }
.wp-group-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 9px; }
.wp-group-title {
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: .04em;
  text-transform: uppercase;
  color: var(--muted, #6b7280);
}
.wp-group-empty { margin: 2px 0 0; font-size: 12px; color: var(--faint, #8b95a1); }
.wp-grid { display: grid; gap: 12px; }

.wp-theme-bar {
  margin-top: 14px;
  padding: 14px;
  border: 1px solid var(--border, #e5eaf1);
  border-radius: 14px;
  background: var(--surface-muted, #f8fafc);
}
.wp-theme-bar-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.wp-theme-bar-title { font-size: 13.5px; font-weight: 700; color: inherit; }
.wp-theme-bar-sub { margin-top: 4px; font-size: 12px; color: var(--muted, #6b7280); }
.wp-theme-bar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wp-theme-default-label { font-size: 12px; color: var(--muted, #6b7280); }
.wp-theme-group { margin-top: 12px; }
.wp-theme-group-label {
  margin: 2px 0 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .08em;
  text-transform: uppercase;
  color: var(--muted, #7a8594);
}
/* No horizontal scroller: every theme is visible at once. The light family
   grows to multiple rows instead of hiding behind an overflow rail. */
.wp-theme-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 10px;
  margin-top: 8px;
}
.wp-theme-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--border, #e3e8ef);
  border-radius: 12px;
  background: var(--surface, #fff);
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.wp-theme-card:hover { border-color: var(--accent, #2F6FED); }
.wp-theme-card.on { border-color: var(--accent, #2F6FED); box-shadow: inset 0 0 0 1px var(--accent, #2F6FED); }
.wp-theme-card:focus-visible { outline: 2px solid var(--accent, #2F6FED); outline-offset: 2px; }
.wp-theme-swatches { display: flex; gap: 4px; }
.wp-theme-swatches i { width: 20px; height: 11px; border-radius: 3px; display: block; }
.wp-theme-name { font-size: 12.5px; font-weight: 700; }
.wp-theme-hint {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: normal;
  font-size: 11px;
  line-height: 1.45;
  min-height: 2.9em;
  color: var(--muted, #6b7280);
}
.wp-theme-fonts { display: flex; gap: 8px; align-items: baseline; min-width: 0; margin-top: auto; }
.wp-theme-fonts span,
.wp-theme-fonts code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--muted, #3a4250);
}

/* Scroll wheels still work; the rail itself is not drawn. */
.modal.plugin-overlay:has(.wp-gallery) { scrollbar-width: none; }
.modal.plugin-overlay:has(.wp-gallery)::-webkit-scrollbar { width: 0; height: 0; }
.settings-card .settings-content:has(.wp-theme-bar) { scrollbar-width: none; }
.settings-card .settings-content:has(.wp-theme-bar)::-webkit-scrollbar { width: 0; height: 0; }

.wp-gallery.compact .wp-group { margin-top: 14px; }
.wp-gallery.compact .wp-theme-card .wp-theme-hint { display: none; }

@media (prefers-reduced-motion: reduce) {
  .wp-btn, .wp-card, .wp-card-media { transition: none; }
  .wp-card:hover { transform: none; }
  .wp-card:hover .wp-card-media { transform: none; }
}

/* ── the plugin's own dropdown ───────────────────────────────────────────────
   A drop-in plugin cannot import the app's ThemeSelect component, so it draws this one.
   The list opens IN FLOW: the gallery overlay and the settings card both clip
   overflow, so a portal/fixed menu would be cut off at the panel edge. */
.wp-sel { position: relative; display: inline-block; min-width: 132px; }
.wp-sel-trigger {
  display: inline-flex; align-items: center; gap: 6px; width: 100%;
  height: 28px; padding: 0 8px 0 10px;
  border: 1px solid var(--border, rgba(0,0,0,.14));
  border-radius: 7px;
  background: var(--surface-muted, rgba(0,0,0,.04));
  color: inherit; font-size: 12px; text-align: left; cursor: pointer;
}
.wp-sel-trigger:hover:not(:disabled) { border-color: var(--accent, #2F6FED); }
.wp-sel.open .wp-sel-trigger {
  border-color: var(--accent, #2F6FED);
  box-shadow: inset 0 0 0 1px var(--accent, #2F6FED);
}
.wp-sel-trigger:disabled { opacity: .55; cursor: not-allowed; }
.wp-sel-value { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wp-sel-chev { flex: none; color: var(--faint, #6b7280); }
.wp-sel.open .wp-sel-chev { transform: rotate(180deg); }
.wp-sel-menu {
  position: absolute; z-index: 40; left: 0; right: 0; top: calc(100% + 4px);
  margin: 0; padding: 4px; list-style: none;
  max-height: 260px; overflow: auto;
  border: 1px solid var(--border, rgba(0,0,0,.14));
  border-radius: 9px;
  background: var(--surface, #fff);
  box-shadow: 0 10px 28px rgba(0,0,0,.16);
}
:where(.wp-sel-menu)::-webkit-scrollbar { width: var(--scrollbar-size, 8px); height: var(--scrollbar-size, 8px); }
:where(.wp-sel-menu)::-webkit-scrollbar-track { background: var(--scrollbar-track, transparent); }
:where(.wp-sel-menu)::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
:where(.wp-sel-menu)::-webkit-scrollbar-corner { background: transparent; }
:where(.wp-sel-menu)::-webkit-scrollbar-thumb {
  min-width: 28px; min-height: 28px;
  border: 2px solid transparent; border-radius: var(--scrollbar-radius, 999px);
  background-clip: content-box;
  background-color: var(--scrollbar-thumb, color-mix(in srgb, var(--scrollbar-ink, var(--ink, #1c212b)) 16%, transparent));
}
:where(.wp-sel-menu):hover::-webkit-scrollbar-thumb {
  background-color: var(--scrollbar-thumb-reveal, color-mix(in srgb, var(--scrollbar-ink, var(--ink, #1c212b)) 28%, transparent));
}
:where(.wp-sel-menu)::-webkit-scrollbar-thumb:hover {
  background-color: var(--scrollbar-thumb-hover, color-mix(in srgb, var(--scrollbar-ink, var(--ink, #1c212b)) 42%, transparent));
}
:where(.wp-sel-menu)::-webkit-scrollbar-thumb:active {
  background-color: var(--scrollbar-thumb-active, color-mix(in srgb, var(--scrollbar-ink, var(--ink, #1c212b)) 58%, transparent));
}
.wp-sel-menu button {
  display: block; width: 100%; padding: 6px 8px;
  border: 0; border-radius: 6px; background: transparent;
  color: inherit; font-size: 12px; text-align: left; cursor: pointer;
}
.wp-sel-menu button:hover { background: var(--hover, rgba(0,0,0,.06)); }
.wp-sel-menu button.on { background: var(--active, rgba(47,111,237,.14)); color: var(--accent, #2F6FED); }
.wp-sel-group {
  padding: 6px 8px 2px; font-size: 10.5px; letter-spacing: .06em;
  text-transform: uppercase; color: var(--faint, #6b7280);
}

/* ── homepage floating wallpaper opacity dock ───────────────────────────────
   Zero layout footprint (position: absolute), collapsed by default, expands on
   hover/focus/drag with strictly fixed geometry so dragging never jitters. */
.wp-op-dock {
  position: absolute;
  top: 3px;
  z-index: 24;
  display: flex;
  flex-direction: column;
  align-items: center;
  pointer-events: none;
}
.wp-op-dock.is-chat {
  left: 50%;
  transform: translateX(-50%);
}
.wp-op-dock.is-stage {
  top: 10px;
  right: 16px;
  align-items: flex-end;
}

.wp-op-pill {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 3px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface, #ffffff) 74%, transparent);
  border: 1px solid color-mix(in srgb, var(--border, rgba(0,0,0,.12)) 78%, transparent);
  box-shadow: 0 2px 10px rgba(0, 0, 0, .06);
  backdrop-filter: blur(10px);
  color: var(--muted, #6b7280);
  opacity: .56;
  transition: opacity .16s ease, background-color .16s ease, border-color .16s ease, box-shadow .16s ease;
}
.wp-op-dock.is-open .wp-op-pill,
.wp-op-dock.is-hinting .wp-op-pill {
  opacity: 1;
  background: color-mix(in srgb, var(--surface, #ffffff) 92%, transparent);
  border-color: var(--border, rgba(0,0,0,.16));
  box-shadow: 0 4px 16px rgba(0, 0, 0, .12);
  color: var(--ink, #1a1f2c);
}

.wp-op-trigger {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.wp-op-trigger:focus-visible {
  outline: 2px solid var(--accent, #2F6FED);
  outline-offset: 1px;
}

/* Fixed expanded width: label + track + tabular percentage + always-in-flow
   reset button. Width never changes between 0%, default%, and 100%, eliminating
   horizontal track jumps under the cursor. */
.wp-op-panel {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: 0;
  padding-left: 0;
  padding-right: 0;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
  white-space: nowrap;
  transition: width .16s ease, opacity .14s ease, padding .16s ease;
}
.wp-op-dock.is-open .wp-op-panel {
  width: 214px;
  padding-left: 6px;
  padding-right: 6px;
  opacity: 1;
  pointer-events: auto;
}

.wp-op-label {
  flex: none;
  font-size: 11px;
  font-weight: 500;
  color: var(--muted, #6b7280);
  user-select: none;
}

.wp-op-track-wrap {
  position: relative;
  flex: none;
  width: 92px;
  height: 20px;
  display: flex;
  align-items: center;
}
.wp-op-default-mark {
  position: absolute;
  top: 4px;
  bottom: 4px;
  width: 2px;
  margin-left: -1px;
  border-radius: 1px;
  background: color-mix(in srgb, var(--ink, #1a1f2c) 38%, transparent);
  pointer-events: none;
  z-index: 0;
}

.wp-op-slider {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 4px;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ink, #1a1f2c) 16%, transparent);
  accent-color: var(--accent, #2F6FED);
  cursor: pointer;
}
.wp-op-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 13px;
  height: 13px;
  border-radius: 999px;
  background: var(--surface, #fff);
  border: 2px solid var(--accent, #2F6FED);
  box-shadow: 0 1px 4px rgba(0, 0, 0, .2);
  cursor: grab;
}
.wp-op-slider:active::-webkit-slider-thumb {
  cursor: grabbing;
}
.wp-op-slider::-moz-range-thumb {
  width: 13px;
  height: 13px;
  border-radius: 999px;
  background: var(--surface, #fff);
  border: 2px solid var(--accent, #2F6FED);
  box-shadow: 0 1px 4px rgba(0, 0, 0, .2);
  cursor: grab;
}
.wp-op-slider:focus-visible {
  outline: 2px solid var(--accent, #2F6FED);
  outline-offset: 3px;
}

.wp-op-value {
  flex: none;
  width: 34px;
  text-align: right;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--ink, #1a1f2c);
  user-select: none;
}
.wp-op-value.is-pending {
  color: var(--accent, #2F6FED);
}

.wp-op-reset {
  flex: none;
  width: 34px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--border, rgba(0,0,0,.14));
  border-radius: 999px;
  background: transparent;
  color: var(--muted, #6b7280);
  font-size: 10.5px;
  line-height: 18px;
  text-align: center;
  cursor: pointer;
}
.wp-op-reset:hover {
  border-color: var(--accent, #2F6FED);
  color: var(--accent, #2F6FED);
}
.wp-op-reset.is-hidden {
  visibility: hidden;
  pointer-events: none;
}

.wp-op-coachmark {
  pointer-events: auto;
  margin-top: 8px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 9px;
  border: 1px solid var(--border, rgba(0,0,0,.14));
  background: var(--surface, #fff);
  color: var(--ink, #1a1f2c);
  font-size: 11.5px;
  line-height: 1.35;
  white-space: nowrap;
  box-shadow: 0 8px 24px rgba(0, 0, 0, .14);
}
.wp-op-coachmark-close {
  flex: none;
  padding: 2px 7px;
  border: 1px solid var(--border, rgba(0,0,0,.14));
  border-radius: 6px;
  background: var(--surface-muted, rgba(0,0,0,.04));
  color: var(--ink, #1a1f2c);
  font-size: 11px;
  cursor: pointer;
}
.wp-op-coachmark-close:hover {
  border-color: var(--accent, #2F6FED);
  color: var(--accent, #2F6FED);
}

@media (prefers-reduced-motion: reduce) {
  .wp-op-pill, .wp-op-panel { transition: none; }
}
`

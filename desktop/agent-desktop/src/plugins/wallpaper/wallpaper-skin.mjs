/**
 * Theme application and binding actions for the wallpaper plugin.
 *
 * Split out of the plugin factory to keep that file small. This module may
 * freely import the browser-side theme helpers (it is only ever dynamically
 * imported from the plugin's browser branch).
 *
 * Responsibilities:
 *   · createThemeSync   — resolve the active theme, inject/remove the four
 *                         gated sheets, poll for core-side background changes
 *   · createBindingActions — per-image / per-column / default bindings, the
 *                         "apply theme" action, and binding pruning
 */
import {
  applyWallpaperOpacityVars,
  computeOpacityLayers,
  readWallpaperOpacity,
  themeDefaultVisibility,
} from '../wallpaper-opacity'
import { readThemeBindings } from '../wallpaper-store'
import { THEME_KEYS, THEME_VAR_KEY, themeCss, wallpaperVarCss } from '../wallpaper-theme-css'
import {
  THEME_NONE,
  bindTheme,
  pruneImageBindings,
  resolveTheme,
  themeById,
} from '../wallpaper-themes'

export function createThemeSync(deps) {
  const { api, allImages, currentOfMine, builtinToneById, isLocalId, isStopped } = deps
  const onSelectionChange = deps.onSelectionChange ?? (() => {})
  let themeKey = null
  let varKey = null
  let lastSelectionKey = ''
  let timer = null

  const opacityListeners = new Set()
  const onOpacityCommitted = (nextVis) => {
    if (!opacityState.active || opacityState.visibility === nextVis) return
    opacityState = { ...opacityState, visibility: nextVis }
    emitOpacity()
  }
  let opacityState = {
    active: false,
    imageId: null,
    defaultVisibility: 0.25,
    visibility: 0.25,
    onCommitted: onOpacityCommitted,
  }

  function emitOpacity() {
    for (const listener of [...opacityListeners]) {
      try {
        listener(opacityState)
      } catch {
        /* one broken listener must not block others */
      }
    }
  }

  function setOpacityState(next) {
    if (
      opacityState.active === next.active &&
      opacityState.imageId === next.imageId &&
      opacityState.defaultVisibility === next.defaultVisibility &&
      opacityState.visibility === next.visibility
    ) {
      return
    }
    opacityState = { ...next, onCommitted: onOpacityCommitted }
    emitOpacity()
  }

  function isThemeChromeEnabled() {
    if (typeof api.settings?.get !== 'function') return true
    return api.settings.get('themeChrome') !== false
  }

  function syncOpacity(selection, theme) {
    if (!selection) {
      applyWallpaperOpacityVars(null)
      setOpacityState({ active: false, imageId: null, defaultVisibility: 0.25, visibility: 0.25 })
      return
    }
    const effectiveTheme = isThemeChromeEnabled() ? theme : null
    const defaultVisibility = themeDefaultVisibility(effectiveTheme, selection.scrim ?? 'mid')
    const saved = readWallpaperOpacity(selection.imageId)
    const visibility = saved ?? defaultVisibility
    applyWallpaperOpacityVars(computeOpacityLayers(visibility, defaultVisibility))
    setOpacityState({ active: true, imageId: selection.imageId, defaultVisibility, visibility })
  }

  function resolveCurrentTheme(selection) {
    const imageId = selection.imageId
    const isLocal = isLocalId(imageId)
    const tone = builtinToneById.get(imageId)
    if (!isLocal && tone === undefined) return { valid: false, theme: null }
    const group = isLocal ? 'local' : tone === 'deep' ? 'deep' : 'light'
    const resolved = resolveTheme(readThemeBindings(), imageId, group)
    return { valid: true, theme: themeById(resolved.id) }
  }

  function removeThemeCss() {
    api.css?.remove?.(THEME_VAR_KEY)
    for (const key of THEME_KEYS) api.css?.remove?.(key)
    varKey = null
  }

  function clearTheme() {
    syncOpacity(null, null)
    if (themeKey === null && varKey === null) return
    themeKey = null
    lastSelectionKey = ''
    removeThemeCss()
  }

  function refreshOpacity() {
    if (isStopped()) return
    const selection = currentOfMine()
    if (!selection) {
      syncOpacity(null, null)
      return
    }
    const { valid, theme } = resolveCurrentTheme(selection)
    if (!valid) {
      syncOpacity(null, null)
      return
    }
    syncOpacity(selection, theme)
  }

  /** Re-render the theme for the current selection, or remove it entirely. */
  function syncTheme() {
    if (isStopped()) return
    const selection = currentOfMine()
    // Tell open panels when the selected wallpaper changes (including a
    // core-side change caught by the poll below) — and when it disappears.
    const selectionKey = selection ? `${selection.imageId}|${selection.fit ?? 'cover'}` : ''
    if (selectionKey !== lastSelectionKey) {
      lastSelectionKey = selectionKey
      onSelectionChange()
    }
    if (!selection) {
      clearTheme()
      return
    }
    const imageId = selection.imageId
    const { valid, theme } = resolveCurrentTheme(selection)
    if (!valid) {
      // Unknown image (deleted, or a selection from a plugin that vanished):
      // never cache a key we cannot render.
      clearTheme()
      return
    }
    syncOpacity(selection, theme)
    const fit = selection.fit ?? 'cover'
    // The effective theme is part of the key: changing a binding while the
    // same image stays selected must re-inject the sheets.
    const key = `${imageId}|${fit}|${theme ? theme.id : THEME_NONE}`
    if (key === themeKey) return
    const css = api.css
    if (!css?.set) return
    // Only after the cheap key check is the gallery (and its SVG data URLs)
    // scanned.
    const image = allImages().find((row) => row.id === imageId)
    if (!image) {
      clearTheme()
      return
    }
    themeKey = key
    if (!theme) {
      // Explicit "no theme": restore the stock shell, keep the key so the poll
      // stays a string comparison.
      removeThemeCss()
      return
    }
    if (varKey !== `${imageId}|${fit}`) {
      // One custom property carries the data URL; the four sheets reference it.
      // Keeping it separate means a theme switch does not rewrite the giant
      // record.
      css.set(THEME_VAR_KEY, wallpaperVarCss(image.url, fit))
      varKey = `${imageId}|${fit}`
    }
    // Without a settings section there is no field to gate on, so the sheets
    // stay on; with one, each switch controls its own sheet.
    const gate = (id) => (typeof api.settingsSection === 'function' ? { when: id } : {})
    const sheets = themeCss(theme)
    css.set(THEME_KEYS[0], sheets.chrome, gate('themeChrome'))
    css.set(THEME_KEYS[1], sheets.bubbles, gate('themeBubbles'))
    css.set(THEME_KEYS[2], sheets.font, gate('themeFont'))
    css.set(THEME_KEYS[3], sheets.settings, gate('themeSettings'))
  }

  /**
   * The shell can change the background without telling us (its own settings
   * dropdown, another plugin, another window). A light poll keeps the theme in
   * step without depending on a core-side event that does not exist.
   */
  function startWatch() {
    if (timer !== null) return
    timer = setInterval(syncTheme, 2000)
  }

  function stopWatch() {
    if (timer === null) return
    clearInterval(timer)
    timer = null
  }

  function getOpacityState() {
    return opacityState
  }

  function subscribeOpacityState(listener) {
    opacityListeners.add(listener)
    return () => {
      opacityListeners.delete(listener)
    }
  }

  return {
    syncTheme,
    clearTheme,
    startWatch,
    stopWatch,
    refreshOpacity,
    getOpacityState,
    subscribeOpacityState,
  }
}

export function createBindingActions(deps) {
  const {
    allImages,
    currentOfMine,
    builtinToneById,
    isLocalId,
    isStopped,
    readBindings,
    writeBindings,
    clearBindings,
    syncTheme,
    notifyPanels,
    apply,
  } = deps

  function resolveImage(image) {
    const group = isLocalId(image.id) ? 'local' : image.tone === 'deep' ? 'deep' : 'light'
    const resolved = resolveTheme(readBindings(), image.id, group)
    return { ...resolved, group, theme: themeById(resolved.id) }
  }

  function currentMineImage() {
    const selection = currentOfMine()
    if (!selection) return null
    return {
      id: selection.imageId,
      imageId: selection.imageId,
      tone: builtinToneById.get(selection.imageId),
    }
  }

  function commit(next) {
    writeBindings(next)
    syncTheme()
    notifyPanels()
  }

  function setImageBinding(image, value) {
    if (isStopped()) return
    commit(bindTheme(readBindings(), { kind: 'image', imageId: image.id }, value))
  }

  function setGroupBinding(group, value) {
    if (isStopped()) return
    commit(bindTheme(readBindings(), { kind: 'group', group }, value))
  }

  function setDefaultBinding(value) {
    if (isStopped()) return
    commit(bindTheme(readBindings(), { kind: 'default' }, value))
  }

  function resetBindings() {
    if (isStopped()) return
    clearBindings()
    syncTheme()
    notifyPanels()
  }

  /** Drop bindings whose image no longer exists (local art was removed). */
  function pruneBindings() {
    const valid = new Set(allImages().map((image) => image.id))
    writeBindings(pruneImageBindings(readBindings(), valid))
    notifyPanels()
  }

  /**
   * Apply a theme explicitly: its own wallpaper + an explicit binding for that
   * wallpaper. The button that calls this says "含壁纸", so the image switch is
   * not a hidden side effect.
   */
  function applyTheme(theme) {
    if (isStopped()) return null
    const image = allImages().find((row) => row.id === theme.wallpaperId)
    if (!image) return null
    setImageBinding(image, theme.id)
    return apply(image)
  }

  return {
    resolveImage,
    currentMineImage,
    setImageBinding,
    setGroupBinding,
    setDefaultBinding,
    resetBindings,
    pruneBindings,
    applyTheme,
  }
}

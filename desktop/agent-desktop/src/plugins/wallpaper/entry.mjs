/**
 * Wallpaper plugin — SOURCE of the drop-in bundle.
 *
 * This file is NOT the plugin entry Vite sees: it deliberately sits one level
 * below `src/plugins/`, so `import.meta.glob('/src/plugins/*.plugin.mjs')` does
 * not pick it up and the desktop shell loads the plugin from the host instead
 * (`/plugin-modules/wallpaper.plugin.mjs`). That is what makes it a true
 * drop-in: editing themes or photos only rebuilds this one file
 * (`scripts/build-wallpaper-dropin.mjs`), never the Tauri binary.
 *
 * Built by esbuild into a single self-contained `.mjs`; every sibling helper is
 * inlined, and `wallpaper-photo-src` is swapped for a generated module that
 * carries the photos as data URLs.
 */
import { WALLPAPER_CSS } from './wallpaper-ui-css.mjs'

/**
 * wallpaper — a desktop-only plugin that turns the chat panel's background
 * layer into a small wallpaper studio.
 *
 * This module is evaluated twice (the plugin contract):
 *   · tui-host  → `tools/modules/servers` are true, but this plugin has no
 *                 headless half: it returns immediately. Wallpaper state lives
 *                 in the browser (localStorage + the shell's background store),
 *                 which a host process cannot drive.
 *   · browser   → `ui/extras` are true: gallery, commands, slash, settings,
 *                 rotation timer and local image import.
 *
 * IMPORTANT: the module top level must stay Node-safe (no .ts imports, no DOM
 * access, no bare packages). Browser helpers are imported inside the factory's
 * `ui|extras` branch; this is what lets tui-host evaluate the file at all.
 *
 * Everything it shows is generated offline (SVG data URLs) or imported from the
 * user's disk (resized to bounded JPEG data URLs). It never fetches a URL, which
 * keeps the shell usable offline and avoids turning a background into a tracking
 * pixel.
 *
 * Design note: `design/wallpaper-plugin.md`.
 */
let slashRunner = null

/**
 * Module-level slash export: the loader discovers this without running the
 * factory (`slash::scan` re-reads exports and would otherwise clear a command
 * registered only through `api.slash`). `run` delegates to the live factory.
 */
export const slash = [
  {
    name: 'wallpaper',
    description: '切换桌面壁纸与主题（list / next / random / clear / rotate / theme）',
    usage: '/wallpaper [list|next|random|clear|rotate on|off|theme list|<id>|none|inherit|<id>]',
    run: (args) =>
      typeof slashRunner === 'function' ? slashRunner(args) : '壁纸插件仍在加载，请稍后再试',
  },
]

const UI_ID = 'wallpaper.gallery'
const ACTION_ID = 'wallpaper.action'
const HEARTBEAT_MS = 15_000
const COLORS = {
  accent: '#2F6FED',
  ink: '#1a1f2c',
  dim: '#6b7280',
  line: '#e5e7eb',
  soft: '#f8fafc',
  card: '#ffffff',
  danger: '#b42318',
  ok: '#067647',
}

function capsOf(api) {
  return (
    api.capabilities ?? {
      tools: false,
      modules: false,
      servers: false,
      ui: true,
      extras: true,
    }
  )
}

function labelOf(options, value) {
  return options.find((option) => option.value === value)?.label ?? value
}

function errorText(err) {
  return err instanceof Error ? err.message : String(err)
}

export default async function wallpaper(api) {
  const caps = capsOf(api)
  // Host evaluation: no browser state to drive. Return a no-op teardown so the
  // loader records a successfully loaded plugin instead of a failed one.
  if (!caps.ui && !caps.extras) return () => {}

  // Browser-only helpers are imported HERE, not at module top: tui-host runs
  // the same file in Node where `.ts` specifiers do not resolve.
  const { h, useState, useRef, useEffect } = api.ui

  const [
    catalog,
    store,
    imageTools,
    uiTools,
    panelTools,
    skinTools,
    slashTools,
    themesModule,
    selectTools,
    opacityUiTools,
  ] = await Promise.all([
    import('../wallpaper-catalog'),
    import('../wallpaper-store'),
    import('../wallpaper-image'),
    import('./wallpaper-ui.mjs'),
    import('./wallpaper-panels.mjs'),
    import('./wallpaper-skin.mjs'),
    import('./wallpaper-slash.mjs'),
    import('../wallpaper-themes'),
    import('./wallpaper-select.mjs'),
    import('./wallpaper-opacity-ui.mjs'),
  ])
  // The app's own `ThemeSelect` is not reachable from a drop-in plugin (it lives
  // in the app's Vite graph), so the plugin draws its own dropdown instead.
  const ThemeSelect = selectTools.createThemeSelect(h, { useState, useEffect, useRef })
  const { WALLPAPERS, galleryImages, nextInPool, randomFromPool } = catalog
  const {
    MAX_LOCAL_DATA_URL,
    MAX_LOCAL_IMAGES,
    MOTION_OPTIONS,
    ROTATION_OPTIONS,
    SCOPE_OPTIONS,
    FIT_OPTIONS,
    LOCAL_KEY,
    THEME_BINDINGS_KEY,
    addLocal,
    allImages,
    clearLocal,
    clearThemeBindings,
    localImages,
    makeLocalWallpaper,
    poolImages,
    readLocal,
    readRotationState,
    readSettings,
    readThemeBindings,
    removeLocal,
    rotationMs,
    writeRotationState,
    writeSettings,
    writeThemeBindings,
  } = store
  const { encodeLocalImage } = imageTools
  const { createWallpaperUi } = uiTools
  const { createWallpaperPanels } = panelTools
  const { createBindingActions, createThemeSync } = skinTools
  const { createSlashRunner } = slashTools
  const { DEFAULT_THEME_ID, THEMES, THEME_NONE, themeById } = themesModule

  function hintOf(image) {
    return WALLPAPERS.find((spec) => spec.id === image.id)?.hint ?? '本地图片'
  }

  const builtin = galleryImages()
  const builtinToneById = new Map(builtin.map((image) => [image.id, image.tone]))
  let localIds = new Set()
  let timer = null
  let stopped = false
  let releaseLock = null
  // Only the Web Locks leader owns a timer. Focus/visibility listeners run in
  // every window, so without this a background tab would start rotating too.
  let leader = false
  let lockSupported = false

  /** Open panels follow binding changes made in this or another window. */
  const panelListeners = new Set()
  function subscribePanels(listener) {
    panelListeners.add(listener)
    return () => {
      panelListeners.delete(listener)
    }
  }
  function notifyPanels() {
    for (const listener of [...panelListeners]) {
      try {
        listener()
      } catch {
        /* one broken panel must not stop the others */
      }
    }
  }

  // ── Background contribution ───────────────────────────────────────────────

  /**
   * One contribution call at boot (built-ins + local art together), so the
   * registry never publishes two half-populated states.
   */
  function contribute() {
    if (!api.backgrounds?.add) return
    const local = readLocal()
    localIds = new Set(local.map((row) => row.id))
    api.backgrounds.add([...builtin, ...localImages(local)])
  }

  /**
   * Re-publish local art and drop ids that disappeared (removed here or by a
   * storage failure on a previous write). `add` only upserts by id, so without
   * this a deleted image would stay in the gallery as a ghost.
   */
  function syncLocal() {
    if (stopped) return
    if (!api.backgrounds?.add) return
    const rows = readLocal()
    const next = new Set(rows.map((row) => row.id))
    for (const id of localIds) {
      if (!next.has(id)) api.backgrounds?.remove?.(id)
    }
    localIds = next
    api.backgrounds.add(localImages(rows))
    // A removed current image leaves the selection pointing at nothing; drop
    // its theme rather than leaving a stale image URL in the stylesheet.
    syncTheme()
    notifyPanels()
  }

  function currentOfMine() {
    const current = api.backgrounds?.current?.() ?? null
    return current && current.pluginId === api.name ? current : null
  }

  // Theme application and binding actions live in wallpaper-skin.mjs; the
  // factory closures below supply the live selection/local-id state.
  const themeSync = createThemeSync({
    api,
    allImages,
    currentOfMine,
    builtinToneById,
    isLocalId: (id) => localIds.has(id),
    isStopped: () => stopped,
    onSelectionChange: notifyPanels,
  })
  const syncTheme = themeSync.syncTheme
  const clearTheme = themeSync.clearTheme
  const startThemeWatch = themeSync.startWatch
  const stopThemeWatch = themeSync.stopWatch
  const OpacityControl = opacityUiTools.createOpacityControl({
    h,
    useState,
    useEffect,
    useRef,
    getOpacityState: themeSync.getOpacityState,
    subscribeOpacityState: themeSync.subscribeOpacityState,
  })

  const bindingActions = createBindingActions({
    allImages,
    currentOfMine,
    builtinToneById,
    isLocalId: (id) => localIds.has(id),
    isStopped: () => stopped,
    readBindings: readThemeBindings,
    writeBindings: writeThemeBindings,
    clearBindings: clearThemeBindings,
    syncTheme,
    notifyPanels,
    apply,
  })
  const {
    resolveImage,
    currentMineImage,
    setImageBinding,
    setGroupBinding,
    setDefaultBinding,
    resetBindings,
    pruneBindings,
    applyTheme,
  } = bindingActions

  // Presentation lives in wallpaper-ui.mjs; this factory binds the data access.
  const { btn, GalleryGrid, ThemeBar, themeLabel } = createWallpaperUi(h, {
    colors: COLORS,
    builtin,
    localImages,
    readLocal,
    currentOfMine,
    hintOf,
    useState,
    ThemeSelect,
  })

  function randomImageAndApply() {
    const pick = randomImage()
    if (pick) apply(pick)
  }

  function nextImageAndApply() {
    const pick = nextImage()
    if (pick) apply(pick)
  }

  function clearBackground() {
    clear()
  }

  // Stateful panels live in wallpaper-panels.mjs; they receive the data access
  // and side effects from this factory and never touch storage directly.
  const { Gallery, SettingsPreview } = createWallpaperPanels(h, {
    btn,
    ThemeBar,
    GalleryGrid,
    themes: THEMES,
    colors: COLORS,
    readSettings,
    readLocal,
    importFiles,
    apply,
    applyTheme,
    removeLocal,
    clearLocal,
    syncLocal,
    pruneBindings,
    readBindings: readThemeBindings,
    setImageBinding,
    setGroupBinding,
    setDefaultBinding,
    resetBindings,
    resolveImage,
    defaultThemeId: DEFAULT_THEME_ID,
    themeLabel,
    labelOf,
    rotationOptions: ROTATION_OPTIONS,
    scopeOptions: SCOPE_OPTIONS,
    maxLocalImages: MAX_LOCAL_IMAGES,
    subscribePanels,
    currentOfMineImage: currentMineImage,
    randomImageAndApply,
    nextImageAndApply,
    clearBackground,
    useState,
    useRef,
    useEffect,
  })

  function apply(image, options = {}) {
    if (stopped) return null
    if (!api.backgrounds?.set) return null
    const settings = readSettings()
    const current = api.backgrounds.current?.() ?? null
    const selection = {
      pluginId: api.name,
      imageId: image.id,
      scrim: current?.scrim ?? 'mid',
      fit: options.fit ?? settings.fit,
      motion: options.motion ?? settings.motion,
    }
    api.backgrounds.set(selection)
    syncTheme()
    return selection
  }

  function clear() {
    api.backgrounds?.set?.(null)
    syncTheme()
  }

  function nextImage(pool = allImages()) {
    const current = currentOfMine()
    return nextInPool(pool, current?.imageId ?? null)
  }

  function randomImage(pool = allImages()) {
    const current = currentOfMine()
    return randomFromPool(pool, current?.imageId ?? null)
  }

  /**
   * Import one batch serially (canvas work is main-thread). Each file is
   * independent: one bad image reports its own reason and does not abort the
   * rest. `syncLocal` republishes the gallery, and a first import only becomes
   * the background when nothing is showing.
   */
  async function importFiles(files) {
    const added = []
    const errors = []
    for (const file of files) {
      try {
        const encoded = await encodeLocalImage(file, {
          maxDataUrlChars: MAX_LOCAL_DATA_URL,
        })
        // The plugin may have been disabled while the image decoded.
        if (stopped) return { added, errors }
        if (encoded.dataUrl.length > MAX_LOCAL_DATA_URL) {
          throw new Error('图片压缩后仍然过大，请换一张更小的图片')
        }
        const item = makeLocalWallpaper({
          dataUrl: encoded.dataUrl,
          thumbUrl: encoded.thumbUrl,
          label: file.name.replace(/\.[^.]+$/, ''),
        })
        const result = addLocal(item)
        if (!result.ok) {
          errors.push(`${item.label}：${result.reason}`)
          continue
        }
        if (result.volatile) {
          errors.push(`${item.label}：本地存储不可用，图片只在本次会话可见`)
        }
        added.push(item)
      } catch (err) {
        errors.push(`${file.name}：${errorText(err)}`)
      }
    }
    if (stopped) return { added, errors }
    if (added.length > 0) {
      syncLocal()
      if (!api.backgrounds?.current?.()) apply(added[0])
    }
    return { added, errors }
  }

  // ── Rotation ──────────────────────────────────────────────────────────────

  function rotationTick() {
    if (stopped) return
    const settings = readSettings()
    const intervalMs = rotationMs(settings.rotation)
    if (intervalMs <= 0) return
    // Hidden windows throttle timers unpredictably; don't rotate unseen and
    // don't replay missed ticks (the visible/focus listener catches up once).
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    const now = Date.now()
    const state = readRotationState()
    if (!state || state.intervalMs !== intervalMs) {
      writeRotationState({ lastAppliedAt: now, intervalMs })
      // Turning rotation on with nothing on screen should show something now,
      // not after the first full interval.
      if (!currentOfMine()) {
        const pick = randomImage(poolImages(settings.scope))
        if (pick) apply(pick)
      }
      return
    }
    if (now - state.lastAppliedAt < intervalMs) return
    const pool = poolImages(settings.scope)
    // An empty pool (e.g. "my images" with none left) leaves the current
    // wallpaper alone instead of clearing it.
    const pick = nextImage(pool)
    if (!pick) return
    apply(pick)
    writeRotationState({ lastAppliedAt: now, intervalMs })
  }

  /** A single timeout chain: no timer at all while rotation is off. */
  function schedule() {
    if (timer) clearTimeout(timer)
    timer = null
    if (stopped) return
    // Followers still render the shared selection, but never advance it.
    if (lockSupported && !leader) return
    if (rotationMs(readSettings().rotation) <= 0) return
    timer = setTimeout(() => {
      timer = null
      rotationTick()
      schedule()
    }, HEARTBEAT_MS)
  }

  function restartRotation() {
    // Followers only mirror what the leader writes; advancing here would make
    // two windows rotate at once.
    if (stopped) return
    if (lockSupported && !leader) return
    rotationTick()
    schedule()
  }

  function onVisibility() {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') restartRotation()
  }

  function onFocus() {
    restartRotation()
  }

  /**
   * Another window (dev tab / second launch) applied a background: adopt it so
   * both windows agree. Same-window writes never fire `storage`, which is why
   * the plugin's own apply() updates the shell directly.
   */
  function onStorage(event) {
    // Another window imported/removed local art: refresh the id set before the
    // theme resolves a binding, otherwise the `local` column is unreachable.
    if (event.key === LOCAL_KEY) {
      syncLocal()
      return
    }
    // Another window changed bindings: re-resolve and refresh open panels.
    if (event.key === THEME_BINDINGS_KEY) {
      syncTheme()
      notifyPanels()
      return
    }
    if (event.key !== 'waw:desktop:background') return
    try {
      const next = event.newValue ? JSON.parse(event.newValue) : null
      api.backgrounds?.set?.(next)
      syncTheme()
      notifyPanels()
    } catch {
      /* a malformed value is not worth breaking the page for */
    }
  }

  function startRotation() {
    if (stopped) return
    if (typeof window !== 'undefined') {
      window.addEventListener('visibilitychange', onVisibility)
      window.addEventListener('focus', onFocus)
      window.addEventListener('storage', onStorage)
    }
    // One rotation leader across windows; a waiting lock starts this window's
    // schedule when the previous leader unloads.
    lockSupported =
      typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
    if (lockSupported) {
      void navigator.locks.request('waw:wallpaper-rotation', { mode: 'exclusive' }, () => {
        // The plugin may have been disabled while this request was queued. Give
        // the lock straight back instead of holding it from a dead instance.
        if (stopped) return undefined
        return new Promise((resolve) => {
          leader = true
          releaseLock = resolve
          restartRotation()
        })
      })
      return
    }
    leader = true
    restartRotation()
  }

  function stopRotation() {
    stopped = true
    leader = false
    if (timer) clearTimeout(timer)
    timer = null
    if (typeof window !== 'undefined') {
      window.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('storage', onStorage)
    }
    if (releaseLock) {
      releaseLock()
      releaseLock = null
    }
  }

  // ── Entry points ──────────────────────────────────────────────────────────

  function openGallery() {
    if (!caps.ui) return
    // Mounted once at boot (closed); opening reuses the same render/state.
    api.open(UI_ID)
    api.status(UI_ID, 'active')
  }

  function toggleRotation() {
    const settings = readSettings()
    const next = settings.rotation === 'off' ? '15m' : 'off'
    writeSettings({ rotation: next })
    writeRotationState({ lastAppliedAt: Date.now(), intervalMs: rotationMs(next) })
    if (next !== 'off' && !currentOfMine()) {
      const pick = randomImage(poolImages(settings.scope))
      if (pick) apply(pick)
    }
    return next
  }

  // ── Slash ─────────────────────────────────────────────────────────────────

  const runSlash = createSlashRunner({
    allImages,
    currentOfMine,
    apply,
    randomImage,
    nextImage,
    clear,
    readSettings,
    writeSettings,
    writeRotationState,
    rotationMs,
    rotationOptions: ROTATION_OPTIONS,
    poolImages,
    restartRotation,
    resolveImage,
    builtinToneById,
    readThemeBindings,
    setImageBinding,
    themeById,
    themes: THEMES,
    themeNone: THEME_NONE,
    defaultThemeId: DEFAULT_THEME_ID,
    themeLabel,
    labelOf,
  })

  // ── Contribution wiring ───────────────────────────────────────────────────

  // The module-level `slash` export delegates here (see the top of the file).
  slashRunner = runSlash

  contribute()
  api.css?.set('wallpaper-ui', WALLPAPER_CSS)

  if (caps.ui) {
    api.mount({
      uiId: ACTION_ID,
      plugin: api.name,
      title: '壁纸',
      slot: 'action',
      open: true,
      render: () =>
        h(
          'button',
          {
            type: 'button',
            title: '壁纸',
            'aria-label': '壁纸',
            onClick: openGallery,
          },
          h(
            'svg',
            {
              width: 18,
              height: 18,
              viewBox: '0 0 16 16',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.35,
              'aria-hidden': true,
            },
            h('rect', { x: 1.2, y: 2.4, width: 13.6, height: 11.2, rx: 1.6 }),
            h('circle', { cx: 5.6, cy: 6.2, r: 1.5 }),
            h('path', { d: 'M2.2 12.4l3.4-3.2 2.6 2.4 2.4-2.9 3.2 3.7' }),
          ),
        ),
    })
    api.mount({
      uiId: UI_ID,
      plugin: api.name,
      title: '壁纸',
      slot: 'overlay',
      size: 'lg',
      // Registered now, shown by the command/slash/sidebar button. Keeping one
      // mount means reopening reuses the component state (scroll position,
      // errors) instead of rebuilding it.
      open: false,
      render: (ctx) => h(Gallery, { ctx }),
      lifecycle: 'active',
      pids: [],
    })
  }

  if (caps.extras && typeof api.command === 'function') {
    api.command({
      id: 'wallpaper.gallery',
      label: '壁纸：打开画廊',
      group: '壁纸',
      keys: 'Ctrl+Alt+W',
      run: openGallery,
    })
    api.command({
      id: 'wallpaper.next',
      label: '壁纸：下一张',
      group: '壁纸',
      enabled: () => allImages().length > 1,
      run: () => {
        const pick = nextImage()
        if (pick) apply(pick)
      },
    })
    api.command({
      id: 'wallpaper.random',
      label: '壁纸：随机一张',
      group: '壁纸',
      enabled: () => allImages().length > 1,
      run: () => {
        const pick = randomImage()
        if (pick) apply(pick)
      },
    })
    api.command({
      id: 'wallpaper.rotation',
      label: '壁纸：开/关自动轮换',
      group: '壁纸',
      run: () => {
        toggleRotation()
        restartRotation()
      },
    })
    api.command({
      id: 'wallpaper.clear',
      label: '壁纸：清除背景',
      group: '壁纸',
      enabled: () => currentOfMine() !== null,
      run: clear,
    })
  }

  if (caps.extras && typeof api.settingsSection === 'function') {
    const reapplyCurrent = () => {
      const current = currentOfMine()
      if (!current) return
      const image = allImages().find((row) => row.id === current.imageId)
      if (image) apply(image)
    }
    api.settingsSection({
      title: '壁纸',
      fields: [
        {
          kind: 'select',
          id: 'rotation',
          label: '自动轮换',
          description: '窗口可见时按间隔换下一张；关闭窗口/后台标签不轮换。',
          options: ROTATION_OPTIONS,
          default: 'off',
          onChange: (value) => {
            if (value !== 'off') {
              const intervalMs = rotationMs(value)
              writeRotationState({ lastAppliedAt: Date.now(), intervalMs })
              if (!currentOfMine()) {
                const pick = randomImage(poolImages(readSettings().scope))
                if (pick) apply(pick)
              }
            }
            restartRotation()
          },
        },
        {
          kind: 'select',
          id: 'scope',
          label: '轮换范围',
          description:
            '浅色/深色只针对内置壁纸；本地图片只在「全部」和「我的图片」里轮换。范围为「我的图片」且没有图片时，轮换暂停并保留当前壁纸。',
          options: SCOPE_OPTIONS,
          default: 'all',
          onChange: () => {
            const settings = readSettings()
            writeRotationState({
              lastAppliedAt: Date.now(),
              intervalMs: rotationMs(settings.rotation),
            })
            restartRotation()
          },
        },
        {
          kind: 'segmented',
          id: 'fit',
          label: '铺放方式',
          description: '铺满裁切 / 完整留边 / 平铺重复。',
          options: FIT_OPTIONS,
          default: 'cover',
          onChange: reapplyCurrent,
        },
        {
          kind: 'segmented',
          id: 'motion',
          label: '动效',
          description: '缓慢漂移或呼吸；系统开启「减少动态效果」时自动静止。',
          options: MOTION_OPTIONS,
          default: 'none',
          onChange: reapplyCurrent,
        },
        {
          kind: 'toggle',
          id: 'themeChrome',
          label: '壁纸主题：标题栏 / 侧栏 / 聊天',
          description:
            '把同一张壁纸连成一片，标题栏、侧栏与聊天页共用当前主题的外壳；可在主页顶部居中（专注模式右上角）悬停或聚焦调光角标调节壁纸不透明度。关闭后只保留聊天页原有的背景层。',
          default: true,
        },
        {
          kind: 'toggle',
          id: 'themeBubbles',
          label: '透明对话气泡',
          description: '用户气泡与助手正文去掉底板和描边，文字直接浮在壁纸上。',
          default: true,
        },
        {
          kind: 'toggle',
          id: 'themeFont',
          label: '主题字体',
          description: '使用当前主题的字体组合（正文/标题/代码）与字号；关闭后回到界面默认字体。',
          default: true,
        },
        {
          kind: 'toggle',
          id: 'themeSettings',
          label: '主题设置页皮肤',
          description: '设置弹窗使用当前主题的皮肤（浅色磨砂或深色终端），同时隐约透出壁纸。',
          default: true,
        },
      ],
      render: () => h(SettingsPreview),
    })
  }

  const disposers = []
  if (caps.ui && typeof api.ui?.after === 'function') {
    disposers.push(api.ui.after('chat.background', () => h(OpacityControl, { placement: 'chat' })))
    disposers.push(api.ui.after('stage.tabs', () => h(OpacityControl, { placement: 'stage' })))
  }
  if (typeof api.settings?.subscribe === 'function') {
    disposers.push(api.settings.subscribe(() => themeSync.refreshOpacity()))
  }

  // Register the settings section FIRST: gated CSS resolves `when` against the
  // section's defaults, so setting theme sheets before it exists would leave
  // them inactive until the user touched a toggle.
  syncTheme()
  startThemeWatch()
  startRotation()

  return () => {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        /* ignore */
      }
    }
    stopRotation()
    stopThemeWatch()
    clearTheme()
    panelListeners.clear()
    slashRunner = null
    api.css?.remove?.('wallpaper-ui')
  }
}

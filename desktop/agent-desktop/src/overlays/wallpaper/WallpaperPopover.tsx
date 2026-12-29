import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  closePopover,
  getHolographicUi,
  getHolographicUiVersion,
  openWorkshop,
  subscribeHolographicUi,
} from '../../agent/holographic-ui-store'
import { ThemeSelect } from '../../components/settings/ThemeSelect'
import {
  getHostPluginFiles,
  getPluginEntries,
  reloadPlugin,
  subscribePluginEntries,
} from '../../plugin/backend/boot'
import type { RegisteredBackground } from '../../plugin/registry'
import {
  LOCAL_KEY,
  THEME_BINDINGS_KEY,
  clearThemeBindings,
  readThemeBindings,
  writeThemeBindings,
} from '../../plugins/wallpaper-store'
import {
  THEMES,
  THEME_NONE,
  bindTheme,
  groupForImage,
  resolveTheme,
  themeById,
} from '../../plugins/wallpaper-themes'
import {
  bumpUiZoom,
  resetUiZoom,
  useAppSettings,
  type AppearanceMode,
} from '../../settings/app-settings'
import { FONT_SIZE_OPTIONS, UI_ZOOM_STEP } from '../../settings/typography'
import { BACKGROUND_KEY } from '../../store/state'
import { useDesktop } from '../../store'
import type { BackgroundSelection } from '../../types'

const SCRIMS: Array<{ value: BackgroundSelection['scrim']; label: string }> = [
  { value: 'weak', label: '柔和' },
  { value: 'mid', label: '平衡' },
  { value: 'strong', label: '清晰' },
]

const APPEARANCES: Array<{ value: AppearanceMode; label: string }> = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '系统' },
]

const PRESET_THEME_OPTIONS = [
  ...(['light', 'dark'] as const).flatMap((mode) =>
    THEMES.filter((theme) => theme.mode === mode).map((theme) => ({
      value: theme.id,
      label: theme.label,
      group: mode === 'light' ? '亮色系' : '深色系',
    })),
  ),
  { value: THEME_NONE, label: '不使用主题' },
]

function notifyWallpaperBindingsChanged(nextBackground?: BackgroundSelection | null) {
  if (nextBackground !== undefined) {
    // Sync the plugin's `currentOfMine()` / `backgroundRef.current` before
    // `THEME_BINDINGS_KEY` triggers `syncTheme()`, otherwise React's async
    // commit leaves `syncTheme()` reading the previous (or null) background.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: BACKGROUND_KEY,
        newValue: nextBackground ? JSON.stringify(nextBackground) : null,
      }),
    )
  }
  window.dispatchEvent(new StorageEvent('storage', { key: THEME_BINDINGS_KEY }))
}

function buildSelection(
  image: RegisteredBackground,
  scrim: BackgroundSelection['scrim'],
  previous: BackgroundSelection | null,
): BackgroundSelection {
  const same =
    previous?.pluginId === image.pluginId && previous?.imageId === image.id ? previous : null
  return {
    ...(same ?? {}),
    pluginId: image.pluginId,
    imageId: image.id,
    scrim,
  }
}

/**
 * Level 1 mini-popover for quick wallpaper, preset theme, scrim, appearance,
 * font-size, and zoom adjustments anchored above `WallpaperAnchor`.
 */
export function WallpaperPopover() {
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const open = getHolographicUi().activePopover === 'wallpaper'
  const { state, images, dispatch } = useDesktop()
  const [app, patchApp] = useAppSettings()
  const [bindingTick, setBindingTick] = useState(0)
  const [confirmReset, setConfirmReset] = useState(false)
  const [reloadingPlugin, setReloadingPlugin] = useState(false)
  const [, setPluginTick] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    return subscribePluginEntries(() => setPluginTick((v) => v + 1))
  }, [])

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_BINDINGS_KEY || event.key === LOCAL_KEY || event.key === null) {
        setBindingTick((v) => v + 1)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  useEffect(() => {
    if (!open) {
      setConfirmReset(false)
      return
    }
    if (!confirmReset) return
    const timer = window.setTimeout(() => setConfirmReset(false), 3000)
    return () => {
      window.clearTimeout(timer)
    }
  }, [open, confirmReset])

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (rootRef.current?.contains(target)) return
      if (target.closest('.wp-anchor')) return
      if (target.closest('.theme-select-menu')) return
      closePopover()
    }
    document.addEventListener('mousedown', onPointer)
    return () => {
      document.removeEventListener('mousedown', onPointer)
    }
  }, [open])

  const bg = state.background
  const current = images.find((img) => img.pluginId === bg?.pluginId && img.id === bg?.imageId)
  const scrim = bg?.scrim ?? 'mid'
  const zoomPct = Math.round(app.uiZoom * 100)
  const wpUiEntry =
    images.length === 0
      ? (getPluginEntries().find((entry) => entry.name === 'wallpaper') ?? null)
      : null
  const wpHostEntry =
    images.length === 0
      ? (getHostPluginFiles().find((entry) => entry.name === 'wallpaper') ?? null)
      : null
  const wpDiag =
    images.length === 0
      ? `UI: ${wpUiEntry ? `${wpUiEntry.state}${wpUiEntry.reason ? ` (${wpUiEntry.reason})` : ''}` : 'missing'} · Host: ${wpHostEntry ? `${wpHostEntry.state}${wpHostEntry.reason ? ` (${wpHostEntry.reason})` : ''}` : 'missing'}`
      : null

  const activePresetId = useMemo(() => {
    void bindingTick
    if (!current) return THEME_NONE
    const bindings = readThemeBindings()
    const isLocal = current.id.startsWith('local-')
    const group = groupForImage({ tone: current.tone }, isLocal)
    const resolved = resolveTheme(bindings, current.id, group)
    return resolved.id ?? THEME_NONE
  }, [current, open, bindingTick])

  const activePreset = current && activePresetId !== THEME_NONE ? themeById(activePresetId) : null

  const applyPresetTheme = (value: string) => {
    const bindings = readThemeBindings()
    if (value === THEME_NONE) {
      writeThemeBindings(
        bindTheme(
          bindings,
          current ? { kind: 'image', imageId: current.id } : { kind: 'default' },
          THEME_NONE,
        ),
      )
      notifyWallpaperBindingsChanged()
      setBindingTick((v) => v + 1)
      return
    }
    const theme = themeById(value)
    if (!theme) return
    const targetImage =
      images.find((img) => img.pluginId === 'wallpaper' && img.id === theme.wallpaperId) ??
      images.find((img) => img.id === theme.wallpaperId) ??
      null
    if (!targetImage) {
      writeThemeBindings(bindTheme(bindings, { kind: 'default' }, theme.id))
      notifyWallpaperBindingsChanged()
      setBindingTick((v) => v + 1)
      return
    }
    writeThemeBindings(bindTheme(bindings, { kind: 'image', imageId: targetImage.id }, theme.id))
    const nextBackground = buildSelection(targetImage, scrim, bg)
    dispatch({
      type: 'background',
      background: nextBackground,
    })
    notifyWallpaperBindingsChanged(nextBackground)
    setBindingTick((v) => v + 1)
  }

  const resetPresetThemes = () => {
    if (!confirmReset) {
      setConfirmReset(true)
      return
    }
    setConfirmReset(false)
    clearThemeBindings()
    notifyWallpaperBindingsChanged()
    setBindingTick((v) => v + 1)
  }

  if (!open) return null

  return (
    <div ref={rootRef} className="wp-popover" role="dialog" aria-label="壁纸与外观">
      <header className="wp-popover-head">
        <strong>壁纸与外观</strong>
        <div className="wp-head-actions">
          <button
            type="button"
            className="cap-icon-btn"
            title="全屏详情"
            aria-label="全屏详情"
            onClick={() => openWorkshop('wallpaper')}
          >
            ⤢
          </button>
          <button
            type="button"
            className="cap-icon-btn"
            aria-label="关闭"
            onClick={() => closePopover()}
          >
            ×
          </button>
        </div>
      </header>

      <div className="wp-popover-body">
        <div className="wp-section">
          <div className="wp-section-row">
            <span className="wp-label">壁纸与背景 · {images.length}</span>
            {current ? <span className="wp-current-name">{current.label}</span> : null}
          </div>
          <div className="wp-thumb-grid">
            <button
              type="button"
              className={bg === null ? 'wp-thumb wp-thumb-none on' : 'wp-thumb wp-thumb-none'}
              onClick={() => {
                dispatch({ type: 'background', background: null })
                notifyWallpaperBindingsChanged(null)
              }}
            >
              纯色
            </button>
            {images.map((image) => {
              const selected = bg?.pluginId === image.pluginId && bg?.imageId === image.id
              return (
                <button
                  key={`${image.pluginId}:${image.id}`}
                  type="button"
                  className={selected ? 'wp-thumb on' : 'wp-thumb'}
                  title={image.label}
                  aria-label={image.label}
                  style={{
                    backgroundImage: `url(${JSON.stringify(image.previewUrl ?? image.url)})`,
                  }}
                  onClick={() => {
                    const nextBg = buildSelection(image, scrim, bg)
                    dispatch({
                      type: 'background',
                      background: nextBg,
                    })
                    notifyWallpaperBindingsChanged(nextBg)
                  }}
                >
                  <span className="wp-thumb-label">{image.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="wp-section">
          <div className="wp-section-row">
            <span className="wp-label">预设主题（含壁纸）</span>
            <button
              type="button"
              className={confirmReset ? 'wp-zoom-reset is-confirm' : 'wp-zoom-reset'}
              onClick={resetPresetThemes}
            >
              {confirmReset ? '确认还原？' : '还原默认'}
            </button>
          </div>
          <div className="wp-preset-row">
            <ThemeSelect
              value={activePresetId}
              options={PRESET_THEME_OPTIONS}
              ariaLabel="壁纸预设主题（含壁纸）"
              onChange={applyPresetTheme}
            />
            {activePreset ? (
              <span className="wp-preset-swatches" aria-hidden>
                <i style={{ background: activePreset.wallpaper.frameColor }} />
                <i style={{ background: activePreset.ui.surface }} />
                <i style={{ background: activePreset.ui.accent }} />
              </span>
            ) : null}
          </div>
          <span className="wp-hint-sub">
            {images.length === 0
              ? `未加载到壁纸插件资源（0 张）· ${wpDiag}`
              : current
                ? '切换预设主题会同步应用对应壁纸'
                : '纯色模式未启用壁纸主题；选择预设将同步切换壁纸'}
          </span>
          {images.length === 0 ? (
            <button
              type="button"
              className="wp-zoom-reset"
              disabled={reloadingPlugin}
              onClick={() => {
                setReloadingPlugin(true)
                void reloadPlugin('wallpaper').finally(() => setReloadingPlugin(false))
              }}
            >
              {reloadingPlugin ? '重载中…' : '重载壁纸插件'}
            </button>
          ) : null}
        </div>

        <div className="wp-section-row">
          <span className="wp-label">遮罩</span>
          <div className="wp-seg" role="group" aria-label="背景遮罩">
            {SCRIMS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={!current}
                className={bg?.scrim === opt.value ? 'on' : undefined}
                onClick={() => {
                  if (!current) return
                  dispatch({
                    type: 'background',
                    background: buildSelection(current, opt.value, bg),
                  })
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="wp-section-row">
          <span className="wp-label">主题</span>
          <div className="wp-seg" role="group" aria-label="外观主题">
            {APPEARANCES.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={app.appearance === opt.value ? 'on' : undefined}
                onClick={() => patchApp({ appearance: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="wp-section-row">
          <span className="wp-label">字号</span>
          <div className="wp-seg" role="group" aria-label="文字大小">
            {FONT_SIZE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={app.fontSize === opt.value ? 'on' : undefined}
                onClick={() => patchApp({ fontSize: opt.value as typeof app.fontSize })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="wp-section-row">
          <span className="wp-label">缩放</span>
          <div className="wp-zoom">
            <button
              type="button"
              className="wp-zoom-btn"
              aria-label="缩小"
              onClick={() => bumpUiZoom(-UI_ZOOM_STEP)}
            >
              −
            </button>
            <span className="wp-zoom-val">{zoomPct}%</span>
            <button
              type="button"
              className="wp-zoom-btn"
              aria-label="放大"
              onClick={() => bumpUiZoom(UI_ZOOM_STEP)}
            >
              ＋
            </button>
            <button type="button" className="wp-zoom-reset" onClick={() => resetUiZoom()}>
              重置
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

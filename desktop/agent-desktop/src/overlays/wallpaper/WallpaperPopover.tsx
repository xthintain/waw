import { useEffect, useRef, useSyncExternalStore } from 'react'
import {
  closePopover,
  getHolographicUi,
  getHolographicUiVersion,
  openWorkshop,
  subscribeHolographicUi,
} from '../../agent/holographic-ui-store'
import type { RegisteredBackground } from '../../plugin/registry'
import {
  bumpUiZoom,
  resetUiZoom,
  useAppSettings,
  type AppearanceMode,
} from '../../settings/app-settings'
import { FONT_SIZE_OPTIONS, UI_ZOOM_STEP } from '../../settings/typography'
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
 * Level 1 mini-popover for quick wallpaper, scrim, theme, font-size, and zoom
 * adjustments anchored above `WallpaperAnchor`.
 */
export function WallpaperPopover() {
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const open = getHolographicUi().activePopover === 'wallpaper'
  const { state, images, dispatch } = useDesktop()
  const [app, patchApp] = useAppSettings()
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (rootRef.current?.contains(target)) return
      if (target.closest('.wp-anchor')) return
      closePopover()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      closePopover()
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  if (!open) return null

  const bg = state.background
  const current = images.find((img) => img.pluginId === bg?.pluginId && img.id === bg?.imageId)
  const scrim = bg?.scrim ?? 'mid'
  const zoomPct = Math.round(app.uiZoom * 100)

  return (
    <div
      ref={rootRef}
      className="wp-popover"
      role="dialog"
      aria-label="壁纸与外观"
      onMouseDown={(event) => event.stopPropagation()}
    >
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
          <span className="wp-label">壁纸预设</span>
          <div className="wp-thumb-grid">
            <button
              type="button"
              className={bg === null ? 'wp-thumb wp-thumb-none on' : 'wp-thumb wp-thumb-none'}
              onClick={() => dispatch({ type: 'background', background: null })}
            >
              纯色
            </button>
            {images.slice(0, 8).map((image) => {
              const selected = bg?.pluginId === image.pluginId && bg?.imageId === image.id
              return (
                <button
                  key={`${image.pluginId}:${image.id}`}
                  type="button"
                  className={selected ? 'wp-thumb on' : 'wp-thumb'}
                  title={image.label}
                  aria-label={image.label}
                  style={{
                    backgroundImage: `url("${image.previewUrl ?? image.url}")`,
                  }}
                  onClick={() =>
                    dispatch({
                      type: 'background',
                      background: buildSelection(image, scrim, bg),
                    })
                  }
                />
              )
            })}
          </div>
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

import { useMemo, useSyncExternalStore } from 'react'
import {
  closeWorkshop,
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
} from '../../agent/holographic-ui-store'
import { PluginSection } from '../../components/settings/PluginSection'
import { TypographyPanel } from '../../components/settings/TypographyPanel'
import { getSettingsSections, type RegisteredBackground } from '../../plugin/registry'
import { UiSlot } from '../../plugin/UiSlot'
import { useAppSettings, type AppearanceMode } from '../../settings/app-settings'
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
  { value: 'system', label: '跟随系统' },
]

const WALLPAPER_SEC_RE = /wallpaper|background|壁纸|背景/i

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
 * Level 2 fullscreen workshop (`activeWorkshop === 'wallpaper'`).
 *
 * Combines the complete wallpaper gallery, live theme/scrim preview,
 * `TypographyPanel`, and any wallpaper plugin settings sections in one
 * dedicated surface.
 */
export function WallpaperWorkshop() {
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const open = getHolographicUi().activeWorkshop === 'wallpaper'
  const { state, images, plugins, dispatch } = useDesktop()
  const [app, patchApp] = useAppSettings()

  const wallpaperSections = useMemo(
    () =>
      getSettingsSections(plugins).filter(
        (sec) => WALLPAPER_SEC_RE.test(sec.pluginId) || WALLPAPER_SEC_RE.test(sec.title),
      ),
    [plugins],
  )

  if (!open) return null

  const bg = state.background
  const current =
    images.find((img) => img.pluginId === bg?.pluginId && img.id === bg?.imageId) ?? null
  const scrim = bg?.scrim ?? 'mid'

  const hasPluginGallery = wallpaperSections.some(
    (sec) => sec.pluginId === 'wallpaper' && Boolean(sec.render),
  )

  return (
    <div
      className="wp-workshop-back"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeWorkshop()
      }}
    >
      <div className="wp-workshop" role="dialog" aria-modal="true" aria-label="壁纸与排版工作坊">
        <header className="wp-workshop-head">
          <h2>壁纸与排版工作坊</h2>
          <button
            type="button"
            className="cap-icon-btn wp-workshop-close"
            aria-label="关闭工作坊"
            onClick={() => closeWorkshop()}
          >
            ×
          </button>
        </header>

        <div className="wp-workshop-body">
          <div className="wp-preview-card" data-scrim={current ? scrim : 'none'}>
            {current ? (
              <div
                className="wp-preview-bg"
                style={{ backgroundImage: `url(${JSON.stringify(current.url)})` }}
              />
            ) : null}
            <div className="wp-preview-scrim" />
            <div className="wp-preview-content">
              <span className="wp-preview-badge">
                实时预览 · {current ? current.label : '默认纯色'}
              </span>
              <p className="wp-preview-sample">好的界面退居幕后，让你的内容与思考自然浮现。</p>
              <div className="wp-preview-controls">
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
            </div>
          </div>

          {wallpaperSections.map((sec) => (
            <UiSlot key={`${sec.pluginId}:${sec.title}`} id="settings.plugin-section">
              <PluginSection contribution={sec} />
            </UiSlot>
          ))}

          {!hasPluginGallery ? (
            <section className="wp-gallery-sec">
              <h3>壁纸画廊</h3>
              <div className="wp-gallery-grid">
                <button
                  type="button"
                  className={bg === null ? 'wp-gallery-card on' : 'wp-gallery-card'}
                  onClick={() => dispatch({ type: 'background', background: null })}
                >
                  <div className="wp-gallery-thumb wp-thumb-none">纯色</div>
                  <span className="wp-gallery-name">默认纯色</span>
                </button>
                {images.map((image) => {
                  const selected = bg?.pluginId === image.pluginId && bg?.imageId === image.id
                  return (
                    <button
                      key={`${image.pluginId}:${image.id}`}
                      type="button"
                      className={selected ? 'wp-gallery-card on' : 'wp-gallery-card'}
                      onClick={() =>
                        dispatch({
                          type: 'background',
                          background: buildSelection(image, scrim, bg),
                        })
                      }
                    >
                      <div
                        className="wp-gallery-thumb"
                        style={{
                          backgroundImage: `url(${JSON.stringify(image.previewUrl ?? image.url)})`,
                        }}
                      />
                      <span className="wp-gallery-name">{image.label}</span>
                    </button>
                  )
                })}
              </div>
            </section>
          ) : null}

          <UiSlot id="settings.typography">
            <TypographyPanel />
          </UiSlot>
        </div>
      </div>
    </div>
  )
}

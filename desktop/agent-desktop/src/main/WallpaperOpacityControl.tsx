import { useEffect, useRef, useState } from 'react'
import {
  DEFAULT_WALLPAPER_OPACITY,
  WALLPAPER_OPACITY_MAX,
  WALLPAPER_OPACITY_MIN,
  normalizeWallpaperOpacity,
} from '../plugin/background-selection'
import { resolveBackground } from '../plugin/registry'
import { useDesktop } from '../store'

const HINT_STORAGE_KEY = 'waw.desktop.wallpaperOpacityHintSeen'
const HINT_DURATION_MS = 5_200

function readHintSeen(): boolean {
  try {
    return window.localStorage.getItem(HINT_STORAGE_KEY) === '1'
  } catch {
    return true
  }
}

function markHintSeen(): void {
  try {
    window.localStorage.setItem(HINT_STORAGE_KEY, '1')
  } catch {
    // Storage unavailable (private mode / sandbox): ignore silently.
  }
}

/**
 * 主页壁纸图片不透明度悬浮滑块：
 * - 完全脱离文档流（position: absolute），默认零布局占位，仅在已启用壁纸时挂载；
 * - 静默态收起为极微弱的右上角调光锚点，仅在悬停（hover）/ 键盘聚焦（focus-within）/
 *   拖拽期间原地展开滑动条，实时同步壁纸图片不透明度（通用背景层 + 壁纸主题层双路径）；
 * - 首次启用壁纸时在锚点下方弹出轻量位置提醒，5.2s 后或交互后自动消隐并记忆。
 */
export function WallpaperOpacityControl({ placement }: { placement: 'chat' | 'stage' }) {
  const { state, dispatch, images } = useDesktop()
  const background = state.background
  const image = resolveBackground(background, images)
  const [dragging, setDragging] = useState(false)
  const [showHint, setShowHint] = useState(false)
  const hintShownRef = useRef(false)

  const opacity = normalizeWallpaperOpacity(background?.opacity) ?? DEFAULT_WALLPAPER_OPACITY
  const percent = Math.round(opacity * 100)
  const minPct = Math.round(WALLPAPER_OPACITY_MIN * 100)
  const maxPct = Math.round(WALLPAPER_OPACITY_MAX * 100)

  const hasWallpaper = Boolean(background && image)

  useEffect(() => {
    if (!hasWallpaper) {
      setShowHint(false)
      return
    }
    if (hintShownRef.current || readHintSeen()) return
    hintShownRef.current = true
    setShowHint(true)
    const timer = window.setTimeout(() => {
      setShowHint(false)
      markHintSeen()
    }, HINT_DURATION_MS)
    return () => window.clearTimeout(timer)
  }, [hasWallpaper])

  if (!background || !image) return null

  const dismissHint = () => {
    if (!showHint) return
    setShowHint(false)
    markHintSeen()
  }

  const updateOpacity = (nextPercent: number) => {
    dismissHint()
    const next = normalizeWallpaperOpacity(nextPercent / 100) ?? DEFAULT_WALLPAPER_OPACITY
    dispatch({
      type: 'background',
      background: { ...background, opacity: next },
    })
  }

  return (
    <div
      className={`wp-opacity-dock is-${placement}${dragging ? ' is-open' : ''}${
        showHint ? ' is-hinting' : ''
      }`}
      data-testid="wallpaper-opacity-dock"
      onMouseEnter={dismissHint}
      onFocus={dismissHint}
    >
      <div className="wp-opacity-pill">
        <button
          type="button"
          className="wp-opacity-trigger"
          aria-label={`壁纸图片不透明度 ${percent}%（悬停或聚焦调节）`}
          title={`壁纸图片不透明度 ${percent}%`}
        >
          <svg
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="5.2" />
            <path d="M8 2.8v10.4" />
            <path d="M8 5.2l3.4 3.4" />
            <path d="M8 8.2l2.6 2.6" />
          </svg>
        </button>

        <div className="wp-opacity-panel">
          <span className="wp-opacity-label">壁纸</span>
          <input
            type="range"
            className="wp-opacity-slider"
            aria-label="壁纸图片不透明度"
            min={minPct}
            max={maxPct}
            step={1}
            value={percent}
            onPointerDown={() => setDragging(true)}
            onPointerUp={() => setDragging(false)}
            onPointerCancel={() => setDragging(false)}
            onBlur={() => setDragging(false)}
            onChange={(event) => updateOpacity(Number(event.currentTarget.value))}
          />
          <span className="wp-opacity-value">{percent}%</span>
          {percent < maxPct ? (
            <button
              type="button"
              className="wp-opacity-reset"
              aria-label="恢复壁纸不透明度为 100%"
              title="恢复 100%"
              onClick={() => updateOpacity(maxPct)}
            >
              复位
            </button>
          ) : null}
        </div>
      </div>

      {showHint ? (
        <div className="wp-opacity-coachmark" role="status">
          <span>悬停或聚焦此处可调壁纸透明度</span>
          <button
            type="button"
            className="wp-opacity-coachmark-close"
            aria-label="知道了"
            onClick={dismissHint}
          >
            知道了
          </button>
        </div>
      ) : null}
    </div>
  )
}

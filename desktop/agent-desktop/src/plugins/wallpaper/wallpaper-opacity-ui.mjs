/**
 * Homepage floating wallpaper opacity slider owned by the wallpaper plugin.
 *
 * Mounted via `api.ui.after('chat.background', ...)` and `api.ui.after('stage.tabs', ...)`.
 *
 * Smooth commit-on-release design:
 *   1. Fixed expanded pill geometry — `复位` stays in flow (`visibility: hidden`
 *      at default) and percentage label has fixed tabular width, so the slider
 *      track NEVER shifts horizontally under the pointer while dragging.
 *   2. Dragging/holding keys ONLY updates the local slider readout (`draftPct`),
 *      leaving `:root` wallpaper CSS variables untouched so full-viewport
 *      WebKitGTK backdrop/blur layers never stall the pointer. Once the user
 *      releases (`pointerup` / `keyup` / `blur`) or clicks `复位`, the wallpaper
 *      layers (`--waw-wp-img-opacity` / `--waw-wp-wash-scale`) align in one shot.
 *   3. Drag lock via window `pointerup`/`pointercancel` + 240ms hover-leave grace
 *      timer, so vertical cursor drift never collapses or flashes the pill.
 *   4. Displays the theme's REAL default visibility (e.g. 12% / 15% / 29%) rather
 *      than falsely displaying 100%, with full 0%..100% optical control.
 */
import {
  OPACITY_HINT_KEY,
  applyWallpaperOpacityVars,
  computeOpacityLayers,
  writeWallpaperOpacity,
} from '../wallpaper-opacity'

const HINT_DURATION_MS = 5_200
const LEAVE_GRACE_MS = 240
const SLIDER_NAV_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
])

function readHintSeen() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(OPACITY_HINT_KEY) === '1'
  } catch {
    return true
  }
}

function markHintSeen() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(OPACITY_HINT_KEY, '1')
  } catch {
    /* ignore */
  }
}

export function createOpacityControl(deps) {
  const { h, useState, useEffect, useRef, getOpacityState, subscribeOpacityState } = deps

  return function WallpaperOpacityControl({ placement }) {
    const [snap, setSnap] = useState(() => getOpacityState())
    const [draftPct, setDraftPct] = useState(null)
    const [hovered, setHovered] = useState(false)
    const [focused, setFocused] = useState(false)
    const [dragging, setDragging] = useState(false)
    const [showHint, setShowHint] = useState(false)

    const leaveTimerRef = useRef(null)
    const hintShownRef = useRef(false)
    const draggingRef = useRef(false)
    const keyAdjustRef = useRef(false)
    const draftRef = useRef(null)
    const snapRef = useRef(snap)
    snapRef.current = snap

    useEffect(() => subscribeOpacityState((next) => setSnap(next)), [])

    useEffect(() => {
      if (!snap.active) {
        setShowHint(false)
        setDraftPct(null)
        draftRef.current = null
        return
      }
      if (hintShownRef.current || readHintSeen()) return
      hintShownRef.current = true
      setShowHint(true)
      const timer = setTimeout(() => {
        setShowHint(false)
        markHintSeen()
      }, HINT_DURATION_MS)
      return () => clearTimeout(timer)
    }, [snap.active])

    useEffect(
      () => () => {
        if (leaveTimerRef.current !== null) clearTimeout(leaveTimerRef.current)
      },
      [],
    )

    if (!snap.active) return null

    const defaultPct = Math.round(snap.defaultVisibility * 100)
    const savedPct = Math.round(snap.visibility * 100)
    const percent = draftPct !== null ? draftPct : savedPct
    const isPending = draftPct !== null && draftPct !== savedPct
    const isCustom = percent !== defaultPct
    const isOpen = hovered || focused || dragging

    const dismissHint = () => {
      if (!showHint) return
      setShowHint(false)
      markHintSeen()
    }

    // Only update local slider draft while dragging / holding keys — never mutate
    // full-viewport wallpaper CSS vars mid-drag so WebKitGTK stays responsive.
    const updateDraft = (nextPct) => {
      dismissHint()
      const clamped = Math.max(0, Math.min(100, Math.round(nextPct)))
      draftRef.current = clamped
      setDraftPct(clamped)
      return clamped
    }

    const commitPercent = (pct) => {
      const cur = snapRef.current
      if (!cur.active || !cur.imageId) return
      const clamped = Math.max(0, Math.min(100, Math.round(pct)))
      const defPct = Math.round(cur.defaultVisibility * 100)
      const val = clamped === defPct ? null : clamped / 100
      writeWallpaperOpacity(cur.imageId, val)
      const nextVis = val === null ? cur.defaultVisibility : val
      applyWallpaperOpacityVars(computeOpacityLayers(nextVis, cur.defaultVisibility))
      draftRef.current = null
      setDraftPct(null)
      cur.onCommitted?.(nextVis)
    }

    const onPointerDown = () => {
      dismissHint()
      draggingRef.current = true
      setDragging(true)
      const finish = () => {
        draggingRef.current = false
        setDragging(false)
        if (draftRef.current !== null) commitPercent(draftRef.current)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
      }
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    }

    const onSliderKeyDown = (event) => {
      if (SLIDER_NAV_KEYS.has(event.key)) {
        dismissHint()
        keyAdjustRef.current = true
      }
    }

    const onSliderKeyUp = (event) => {
      if (!keyAdjustRef.current && !SLIDER_NAV_KEYS.has(event.key)) return
      keyAdjustRef.current = false
      if (draftRef.current !== null) commitPercent(draftRef.current)
    }

    const onMouseEnter = () => {
      dismissHint()
      if (leaveTimerRef.current !== null) {
        clearTimeout(leaveTimerRef.current)
        leaveTimerRef.current = null
      }
      setHovered(true)
    }

    const onMouseLeave = () => {
      if (leaveTimerRef.current !== null) clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = setTimeout(() => {
        leaveTimerRef.current = null
        setHovered(false)
      }, LEAVE_GRACE_MS)
    }

    const onFocusCapture = () => {
      dismissHint()
      setFocused(true)
    }

    const onBlurCapture = (event) => {
      if (event.currentTarget.contains(event.relatedTarget)) return
      setFocused(false)
      keyAdjustRef.current = false
      if (!draggingRef.current && draftRef.current !== null) commitPercent(draftRef.current)
    }

    const dockClass = [
      'wp-op-dock',
      placement === 'stage' ? 'is-stage' : 'is-chat',
      isOpen ? 'is-open' : '',
      showHint ? 'is-hinting' : '',
    ]
      .filter(Boolean)
      .join(' ')

    return h(
      'div',
      {
        className: dockClass,
        'data-testid': 'wallpaper-opacity-dock',
        onMouseEnter,
        onMouseLeave,
        onFocusCapture,
        onBlurCapture,
      },
      h(
        'div',
        { className: 'wp-op-pill' },
        h(
          'button',
          {
            type: 'button',
            className: 'wp-op-trigger',
            'aria-label': `壁纸图片不透明度 ${percent}%（当前主题默认 ${defaultPct}%，悬停或聚焦调节）`,
            title: `壁纸不透明度 ${percent}%（默认 ${defaultPct}%）`,
          },
          h(
            'svg',
            {
              viewBox: '0 0 16 16',
              width: 14,
              height: 14,
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.45,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              'aria-hidden': 'true',
            },
            h('circle', { cx: 8, cy: 8, r: 5.2 }),
            h('path', { d: 'M8 2.8v10.4' }),
            h('path', { d: 'M8 5.2l3.4 3.4' }),
            h('path', { d: 'M8 8.2l2.6 2.6' }),
          ),
        ),
        h(
          'div',
          { className: 'wp-op-panel', 'aria-hidden': !isOpen },
          h('span', { className: 'wp-op-label' }, '壁纸'),
          h(
            'div',
            { className: 'wp-op-track-wrap' },
            h('span', {
              className: 'wp-op-default-mark',
              style: { left: `${defaultPct}%` },
              title: `主题默认 ${defaultPct}%`,
              'aria-hidden': 'true',
            }),
            h('input', {
              type: 'range',
              className: 'wp-op-slider',
              'aria-label': '壁纸图片不透明度',
              min: 0,
              max: 100,
              step: 1,
              tabIndex: isOpen ? 0 : -1,
              value: percent,
              onPointerDown,
              onKeyDown: onSliderKeyDown,
              onKeyUp: onSliderKeyUp,
              onChange: (e) => {
                const next = updateDraft(Number(e.currentTarget.value))
                if (!draggingRef.current && !keyAdjustRef.current) commitPercent(next)
              },
            }),
          ),
          h(
            'span',
            { className: `wp-op-value${isPending ? ' is-pending' : ''}` },
            `${percent}%`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: `wp-op-reset${isCustom ? '' : ' is-hidden'}`,
              tabIndex: isOpen && isCustom ? 0 : -1,
              'aria-label': `恢复主题默认不透明度 ${defaultPct}%`,
              title: `恢复默认 ${defaultPct}%`,
              onClick: () => commitPercent(defaultPct),
            },
            '复位',
          ),
        ),
      ),
      showHint
        ? h(
            'div',
            { className: 'wp-op-coachmark', role: 'status' },
            h('span', null, `悬停或聚焦此处可调壁纸透明度（当前默认 ${defaultPct}%）`),
            h(
              'button',
              {
                type: 'button',
                className: 'wp-op-coachmark-close',
                'aria-label': '知道了',
                onClick: dismissHint,
              },
              '知道了',
            ),
          )
        : null,
    )
  }
}

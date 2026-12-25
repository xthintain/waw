import { useSyncExternalStore } from 'react'
import {
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
  togglePopover,
} from '../../agent/holographic-ui-store'

/**
 * Quiet corner anchor in the bottom-right of `.chat-page`.
 *
 * Unfocused: renders a pure icon with zero visible text. On `:hover` or
 * `:focus-visible`, the label `壁纸与外观` expands smoothly. Clicking toggles
 * the `WallpaperPopover`.
 */
export function WallpaperAnchor() {
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const open = getHolographicUi().activePopover === 'wallpaper'

  return (
    <button
      type="button"
      className={open ? 'wp-anchor is-open' : 'wp-anchor'}
      aria-label="壁纸与外观"
      aria-expanded={open}
      aria-haspopup="dialog"
      onClick={() => togglePopover('wallpaper')}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
        <circle cx="7" cy="8" r="1.4" />
        <path d="m17.5 13-4.2-4.2L5 16.5" />
      </svg>
      <span className="wp-anchor-label">壁纸与外观</span>
    </button>
  )
}

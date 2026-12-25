import { useSyncExternalStore } from 'react'
import {
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
  togglePopover,
} from '../agent/holographic-ui-store'

/**
 * Interactive product mark in the chat header.
 *
 * Clicking opens the compact `BrandMenuPopover` (`通用` / `浏览器` / `宿主与关于`)
 * anchored to the top-right corner, keeping global preferences out of the way
 * while remaining one click away in any layout state.
 */
export function BrandMark() {
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const open = getHolographicUi().activePopover === 'brand'

  return (
    <button
      type="button"
      className="thread-brand-btn"
      aria-label="系统偏好与关于"
      aria-expanded={open}
      aria-haspopup="dialog"
      title="系统偏好与关于"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 3,
        border: 0,
        borderRadius: 8,
        background: open ? 'color-mix(in srgb, var(--accent) 14%, transparent)' : 'transparent',
        cursor: 'pointer',
        flex: 'none',
      }}
      onClick={() => togglePopover('brand')}
    >
      <span className="thread-brand-mark" aria-hidden />
    </button>
  )
}

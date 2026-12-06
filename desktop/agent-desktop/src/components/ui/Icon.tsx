/**
 * The shell's line-icon set: one 16-unit grid, 1.4 stroke, `currentColor`.
 *
 * Icons replace the words that used to sit on controls (mode dock, timeline
 * header, node-tree actions). The words are not lost — every caller pairs the
 * glyph with `Tip`, so the name appears on hover and on keyboard focus, and
 * `aria-label` carries it for screen readers.
 */
import type { ReactNode } from 'react'

export type IconName =
  | 'tree'
  | 'branch'
  | 'timeline'
  | 'snapshot'
  | 'demo'
  | 'panel'
  | 'fullscreen'
  | 'panes'
  | 'focus'
  | 'rewind'
  | 'retry'
  | 'fork'
  | 'clock'
  | 'git'
  | 'chat'
  | 'archive'
  | 'alert'
  | 'sort'
  | 'gauge'
  | 'tasks'
  | 'upload'
  | 'close'
  | 'check'
  | 'reject'
  | 'search'
  | 'compare'
  | 'merge'
  | 'globe'

const DOT = (cx: number, cy: number, r = 1.15): ReactNode => (
  <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />
)

const PATHS: Record<IconName, ReactNode> = {
  tree: (
    <>
      <path d="M4 4.6v8.4" />
      <path d="M4 8h5.4v2.4" />
      {DOT(4, 3.2)}
      {DOT(4, 13.4)}
      {DOT(9.4, 11.9)}
    </>
  ),
  branch: (
    <>
      <path d="M4.4 4.8v6.4" />
      <path d="M11.6 7.4v1.2a2.6 2.6 0 0 1-2.6 2.6H5.8" />
      {DOT(4.4, 3.3)}
      {DOT(4.4, 12.7)}
      {DOT(11.6, 5.9)}
    </>
  ),
  timeline: (
    <>
      <path d="M4.5 2.6v10.8" />
      <path d="M7.5 5h5.4M7.5 11h5.4" />
      {DOT(4.5, 5)}
      <circle cx="4.5" cy="11" r="1.15" />
    </>
  ),
  snapshot: (
    <>
      <path d="M2.4 5.4h2.3l1-1.7h4.6l1 1.7h2.3v7.2H2.4z" />
      <circle cx="8" cy="8.8" r="2.3" />
    </>
  ),
  demo: (
    <>
      <path d="M6.2 2.4h3.6" />
      <path d="M6.8 2.4v3.8L3.9 12a1.1 1.1 0 0 0 .9 1.6h6.4a1.1 1.1 0 0 0 .9-1.6L9.2 6.2V2.4" />
      <path d="M5.4 10.2h5.2" />
    </>
  ),
  panel: (
    <>
      <path d="M2.4 3.4h11.2v9.2H2.4z" />
      <path d="M9.9 3.4v9.2" />
    </>
  ),
  fullscreen: (
    <>
      <path d="M2.8 6V2.8h3.2" />
      <path d="M10 2.8h3.2V6" />
      <path d="M13.2 10v3.2H10" />
      <path d="M6 13.2H2.8V10" />
    </>
  ),
  panes: (
    <>
      <path d="M2.4 3.4h11.2v9.2H2.4z" />
      <path d="M6.2 3.4v9.2" />
    </>
  ),
  focus: (
    <>
      <circle cx="8" cy="8" r="4.4" />
      <path d="M8 1.4v2.2M8 12.4v2.2M1.4 8h2.2M12.4 8h2.2" />
      {DOT(8, 8, 1)}
    </>
  ),
  rewind: (
    <>
      <path d="M10.8 4.2v7.6" />
      <path d="M7.4 8H2.2" />
      <path d="M4.8 5.4 2.2 8l2.6 2.6" />
      <path d="M10.8 4.6h2.4M10.8 11.4h2.4" />
    </>
  ),
  retry: (
    <>
      <path d="M13.2 8a5.2 5.2 0 1 1-1.7-3.9" />
      <path d="M13.4 2.6v3.6H9.8" />
    </>
  ),
  fork: (
    <>
      <path d="M8 2.6v3" />
      <path d="M8 5.6 4.6 9v2.4" />
      <path d="M8 5.6 11.4 9v2.4" />
      {DOT(8, 2.2, 1.1)}
      {DOT(4.6, 12.8, 1.1)}
      {DOT(11.4, 12.8, 1.1)}
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="5.2" />
      <path d="M8 4.8V8l2.3 1.5" />
    </>
  ),
  git: (
    <>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M1.8 8h3.8M10.4 8h3.8" />
    </>
  ),
  chat: <path d="M2.6 4.2h10.8v6.4H7.4L4.2 13.2V10.6H2.6z" />,
  archive: (
    <>
      <path d="M2.4 5.4h11.2v7.4H2.4z" />
      <path d="M2 2.6h12v2.8H2z" />
      <path d="M6.4 8.2h3.2" />
    </>
  ),
  alert: (
    <>
      <path d="M8 2.2 14 13.2H2z" />
      <path d="M8 6.4v3.1M8 11.4v.7" />
    </>
  ),
  sort: (
    <>
      <path d="M2.4 4.4h7.4M2.4 8h5.2M2.4 11.6h3.4" />
      <path d="M11.8 3.8v8.4" />
      <path d="M9.7 10 11.8 12.2 13.9 10" />
    </>
  ),
  gauge: (
    <>
      <path d="M2.4 11.8a6.1 6.1 0 1 1 11.2 0" />
      <path d="M8 8.2 10.9 5.3" />
      {DOT(8, 9.8, 1)}
    </>
  ),
  tasks: (
    <>
      <path d="M3 4.4h1.5M3 8h1.5M3 11.6h1.5" />
      <path d="M6.6 4.4h6.6M6.6 8h6.6M6.6 11.6h4.4" />
    </>
  ),
  upload: (
    <>
      <path d="M8 12.2V3.4" />
      <path d="M4.6 6.8 8 3.4l3.4 3.4" />
      <path d="M2.8 13.4h10.4" />
    </>
  ),
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3 3" />
    </>
  ),
  compare: (
    <>
      <path d="M3 5h10M3 11h10" />
      <path d="m5 2.8-2 2.2 2 2.2M11 8.8l2 2.2-2 2.2" />
    </>
  ),
  merge: (
    <>
      <path d="M4 4.8v6.4" />
      <path d="M12 4.8v2.1a2.6 2.6 0 0 1-2.6 2.6H5.8" />
      {DOT(4, 3.3)}
      {DOT(4, 12.7)}
      {DOT(12, 3.3)}
    </>
  ),
  check: (
    <>
      <path d="M3.2 8.4 6.4 11.6 12.8 4.8" />
    </>
  ),
  globe: (
    <>
      <circle cx="8" cy="8" r="5.4" />
      <path d="M2.6 8h10.8" />
      <path d="M8 2.6c1.7 1.7 2.6 3.5 2.6 5.4S9.7 11.7 8 13.4C6.3 11.7 5.4 9.9 5.4 8S6.3 4.3 8 2.6z" />
    </>
  ),
  reject: (
    <>
      <path d="M3.6 6.2h5.6a3.1 3.1 0 0 1 0 6.2H6.2" />
      <path d="M6 3.8 3.4 6.2 6 8.6" />
    </>
  ),
}

export function Icon({
  name,
  size = 14,
  strokeWidth = 1.4,
}: {
  /**
   * Plugin panes name icons by string, so this accepts any name and falls back
   * to the globe: an unknown glyph would otherwise render an empty box.
   */
  name: IconName | (string & {})
  size?: number
  strokeWidth?: number
}) {
  return (
    <svg
      className="ui-icon"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name as IconName] ?? PATHS.globe}
    </svg>
  )
}

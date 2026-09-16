/** Design board — 00 System tokens. Ink renders these as ANSI colors (truecolor). */
export const theme = {
  bg: '#0A0E16',
  panel: '#0D1320',
  line: '#1B2536',
  line2: '#2A3550', // divider lines — one step brighter than `line` so the turn frame reads
  ink: '#D8E0EE',
  dim: '#5B6B80',
  accent: '#45E0C0', // signal teal — the one memorable accent
  tool: '#7FA9F0', // sky
  think: '#9D8CFF', // violet — thinking header / frame accents
  thinkText: '#8A93B8', // pale periwinkle — reasoning body (quiet, secondary)
  thinkCrest: '#CBD4EA', // shimmer crest (the travelling highlight)
  thinkTrough: '#6E7794', // shimmer trough (resting state)
  ok: '#4ADE80',
  err: '#FA6B6B',
  warn: '#F5B942',
  userband: '#122428',
} as const

export type Theme = typeof theme

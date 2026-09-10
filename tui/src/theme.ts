/** Design board — 00 System tokens. Ink renders these as ANSI colors (truecolor). */
export const theme = {
  bg: '#0A0E16',
  panel: '#0D1320',
  line: '#1B2536',
  ink: '#D8E0EE',
  dim: '#5B6B80',
  accent: '#45E0C0', // signal teal — the one memorable accent
  tool: '#7FA9F0', // sky
  think: '#9D8CFF', // violet
  ok: '#4ADE80',
  err: '#FA6B6B',
  warn: '#F5B942',
  userband: '#122428',
} as const

export type Theme = typeof theme

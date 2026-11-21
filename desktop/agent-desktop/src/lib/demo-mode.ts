/** `VITE_DESKTOP_DEMO=1` runs the shell on fixtures, without the TUI host. */
export function isDemoMode(): boolean {
  const flag = (import.meta.env.VITE_DESKTOP_DEMO as string | undefined)?.trim()
  return flag === '1' || flag === 'true'
}

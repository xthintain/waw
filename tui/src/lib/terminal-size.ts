import { useEffect, useState } from 'react'

export interface TerminalSize {
  columns?: number
  rows?: number
}

type SizeStdout = {
  getWindowSize?: () => [number, number]
  columns?: number
  rows?: number
  on?: (event: string, cb: () => void) => unknown
  off?: (event: string, cb: () => void) => unknown
}

function positive(n: number | undefined): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined
}

/**
 * Read the terminal's VISIBLE size. `getWindowSize()` returns the window,
 * while `.rows`/`.columns` can report the console scrollback buffer (huge on
 * Windows consoles), which would let the stream spill over the pinned footer.
 * Prefer the window; fall back to `.rows`/`.columns`; under a test harness or
 * pipe (neither is positive) return undefined so callers stay unbounded.
 */
export function readTerminalSize(stdout: SizeStdout = process.stdout): TerminalSize {
  const g = stdout?.getWindowSize?.()
  const columns = positive(Array.isArray(g) ? g[0] : stdout?.columns)
  const rows = positive(Array.isArray(g) ? g[1] : stdout?.rows)
  return { columns, rows }
}

/**
 * The whole TUI takes its size PASSIVELY: one initial read at mount, then
 * push-only updates from the terminal's `resize` event. No polling, no
 * per-render probing — size syscalls cost O(resizes), not O(frames). Every
 * consumer (stream budget, empty-state card width) draws from this single
 * source so the frame can never mix two different size snapshots.
 */
export function useTerminalSize(): TerminalSize {
  const [size, setSize] = useState<TerminalSize>(() => readTerminalSize())
  useEffect(() => {
    const onResize = () => setSize(readTerminalSize())
    const stdout: SizeStdout = process.stdout
    stdout?.on?.('resize', onResize)
    return () => {
      stdout?.off?.('resize', onResize)
    }
  }, [])
  return size
}

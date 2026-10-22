import { useEffect, useRef, useState } from 'react'

/** How often the display advances. */
export const CLOCK_TICK_MS = 1000
/**
 * How long a counted anchor is trusted before the system clock is read again.
 * The clock therefore costs ONE system read at startup plus one per hour — not
 * one per second — and an hour bounds how far the count can drift.
 */
export const CLOCK_ALIGN_MS = 60 * 60 * 1000

/** A locally-counted wall clock: a system reading plus the ticks counted since. */
export interface ClockState {
  /** The last system reading (ms since epoch). */
  base: number
  /** Ticks counted since `base`. */
  ticks: number
}

/** Anchor the counter to a fresh system reading. */
export function startClock(nowMs: number): ClockState {
  return { base: nowMs, ticks: 0 }
}

/** The time this state represents. */
export function clockValue(s: ClockState): number {
  return s.base + s.ticks * CLOCK_TICK_MS
}

/**
 * Count one tick.
 *
 * `due` means the anchor has aged out: the caller must take a FRESH system
 * reading with `startClock(Date.now())`. That is the only clock read a session
 * makes apart from startup — every other second is one integer add, which is the
 * point: the TUI counts, it does not poll.
 */
export function tickClock(s: ClockState): { state: ClockState; due: boolean } {
  const ticks = s.ticks + 1
  if (ticks * CLOCK_TICK_MS >= CLOCK_ALIGN_MS) return { state: s, due: true }
  return { state: { base: s.base, ticks }, due: false }
}

/**
 * Wall clock + conversation runtime.
 *
 * The display is COUNTED, not sampled: the system clock is read once at startup
 * and once per `CLOCK_ALIGN_MS`, so a running TUI does no clock read per second.
 * The runtime is the ledger of accumulated ACTIVE work (`runtimeMs`, folded from
 * each run's close stats) plus the live span of the current run
 * (`turnStartedAt`) — it freezes when a turn closes and resumes on the next
 * message, so idle time never counts. Both inputs are null/0 before the first
 * message.
 */
export function useClock(
  runtimeMs: number,
  turnStartedAt: number | null,
): { now: number; runtime: number } {
  const [state, setState] = useState<ClockState>(() => startClock(Date.now()))
  // Reuse the startup reading instead of taking a second one, so a session costs
  // exactly ONE system-clock read up front — the "align once at startup" half of
  // the contract, literally.
  const anchor = useRef(state)
  anchor.current = state
  useEffect(() => {
    let s = anchor.current
    const t = setInterval(() => {
      const step = tickClock(s)
      s = step.due ? startClock(Date.now()) : step.state
      setState(s)
    }, CLOCK_TICK_MS)
    return () => clearInterval(t)
  }, [])
  const now = clockValue(state)
  const live = turnStartedAt !== null ? Math.max(0, now - turnStartedAt) : 0
  return { now, runtime: runtimeMs + live }
}

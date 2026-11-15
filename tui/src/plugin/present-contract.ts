/**
 * The gallery wire contract, in one place.
 *
 * Web's `ui::present` is a HITL tool whose payload (`PresentHitl` in
 * `@waw/shared-types`) is drawn by the browser. The TUI mechanism has the same
 * tool contract, but its payload has to travel to whichever shell can draw a
 * gallery — so the shared shape lives here, not in the plugin that happens to
 * declare the tool today.
 *
 * The card/request shape itself lives in `@waw/shared-types` (`tui-wire.ts`),
 * because the desktop shell draws the same payload; this module keeps the
 * plugin-facing names and the sink signature.
 */
import type { TuiPresentItem, TuiPresentRequest } from '@waw/shared-types'

/** One card. Mirrors web `PresentItem` (the parts the model can supply). */
export type PresentItemWire = TuiPresentItem

export type PresentRequestWire = TuiPresentRequest

/**
 * Draw a request and wait for the human's answer.
 *
 * `sessionId` scopes the question to the conversation whose run asked it: two
 * conversations may run (and present) at once, and a client with both open
 * must not close the wrong one's gallery.
 *
 * ABSENT means the shell has no gallery. The mechanism then degrades honestly
 * instead of pretending the user saw something.
 */
export type PresentSink = (
  request: PresentRequestWire,
  signal: AbortSignal,
  sessionId?: string,
) => Promise<unknown>

/**
 * The gallery wire contract, in one place.
 *
 * Web's `ui::present` is a HITL tool whose payload (`PresentHitl` in
 * `@waw/shared-types`) is drawn by the browser. The TUI mechanism has the same
 * tool contract, but its payload has to travel to whichever shell can draw a
 * gallery — so the shared shape lives here, not in the plugin that happens to
 * declare the tool today.
 *
 * This module has no imports on purpose: the feed's event contract and the
 * plugin host both need these types, and neither should pull in the other.
 */

/** One card. Mirrors web `PresentItem` (the parts the model can supply). */
export interface PresentItemWire {
  id?: string
  kind: 'image' | 'file' | 'mermaid' | 'markdown' | 'text' | 'html'
  title?: string
  caption?: string
  /** Workspace-relative (or workspace-absolute) path for an image/file preview. */
  path?: string
  /** `https:` image source. */
  url?: string
  /** Inline `data:image/…;base64,…` source. */
  dataUrl?: string
  mermaid?: string
  markdown?: string
  text?: string
  /** `kind: 'html'` card body — sanitized by the shell before it is drawn. */
  html?: string
  filename?: string
}

export interface PresentRequestWire {
  prompt?: string
  mode?: 'pick_one' | 'pick_many' | 'confirm'
  allowSkip?: boolean
  layout?: 'nine' | 'grid' | 'list' | 'row' | 'custom'
  /** Extra CSS for the sandboxed gallery; no `url()` / `@import`. */
  css?: string
  /** Replacement gallery markup; `{{cards}}` embeds the default cards. */
  html?: string
  items: PresentItemWire[]
}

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

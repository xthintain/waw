/**
 * Session configuration — the ONE definition of "how this conversation was
 * configured", and the only thing a session file records about it.
 *
 * The TUI has three kinds of configuration, and they used to live in three
 * unrelated homes with nothing binding them together:
 *
 *   1. `configDir/config.json`   — the app config (endpoint, model, defaults),
 *      read by `./index.ts`. It can hold an `apiKey`, so it is NEVER copied out.
 *   2. `~/.waw/tui/layout.json`  — the persisted UI layout (chip order, panes).
 *   3. live reducer state        — the session's runtime choices, e.g. the
 *      reasoning level switched with ctrl+r.
 *
 * A session recorded NONE of it: `SessionMeta` was id/title/timestamps, so
 * reopening a conversation restored the text and nothing about how it ran.
 * `SessionConfig` is the snapshot that binds them, and it is deliberately a SAFE
 * SUBSET — values the UI can re-apply, never credentials or endpoints.
 */
import type { PaneMeta } from '../isolated/layout-model.js'
import type { Reasoning } from '../ui-state/model.js'

/** Non-secret configuration a conversation can be restored with. */
export interface SessionConfig {
  /** Model the conversation ran on. */
  model: string
  /** Reasoning effort in force (ctrl+r switches it, per session). */
  reasoningEffort: Reasoning
  /** Context window the kernel was configured with. */
  contextTokens: number
  /** Metric-chip order (reorderable in layout mode). */
  chipOrder: string[]
  /** Docked panes. */
  panes: PaneMeta[]
}

/** The values the App hands over when capturing a snapshot. */
export type ConfigView = SessionConfig

const REASONING: readonly Reasoning[] = ['off', 'low', 'medium', 'high']

function isReasoning(v: unknown): v is Reasoning {
  return typeof v === 'string' && (REASONING as readonly string[]).includes(v)
}

function isEdge(v: unknown): v is NonNullable<PaneMeta['edge']> {
  return v === 'left' || v === 'right' || v === 'bottom'
}

/**
 * Validate a pane list from untrusted input (a session file, `layout.json`).
 * Returns null when the value is not an array at all, so callers can tell
 * "absent/invalid" from "empty".
 */
export function parsePanes(raw: unknown): PaneMeta[] | null {
  if (!Array.isArray(raw)) return null
  const out: PaneMeta[] = []
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue
    const meta = p as { id?: unknown; title?: unknown; edge?: unknown; width?: unknown }
    if (typeof meta.id !== 'string' || typeof meta.title !== 'string') continue
    // A width is an override, not a requirement: a hand-edited or older file
    // without one falls back to the planner's default rather than failing to
    // load, and a nonsense value (0, negative, NaN) is ignored for the same
    // reason — the layout must never be the thing that stops a session starting.
    const width =
      typeof meta.width === 'number' && Number.isFinite(meta.width) && meta.width > 1
        ? Math.floor(meta.width)
        : undefined
    out.push({
      id: meta.id,
      title: meta.title,
      ...(meta.edge !== undefined && isEdge(meta.edge) ? { edge: meta.edge } : {}),
      ...(width !== undefined ? { width } : {}),
    })
  }
  return out
}

/**
 * Snapshot the live configuration. Copies the arrays so a later reducer update
 * (reordering chips, docking a pane) cannot mutate what was written to disk.
 */
export function captureSessionConfig(view: ConfigView): SessionConfig {
  return {
    model: view.model,
    reasoningEffort: view.reasoningEffort,
    contextTokens: view.contextTokens,
    chipOrder: [...view.chipOrder],
    panes: parsePanes(view.panes) ?? [],
  }
}

/**
 * Read a snapshot back from untrusted input (a session file written by an older
 * version, or hand-edited). Unusable fields fall back rather than throwing, so a
 * bad line can never stop a session from loading.
 */
export function parseSessionConfig(raw: unknown): SessionConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  return {
    model: typeof o.model === 'string' ? o.model : '',
    reasoningEffort: isReasoning(o.reasoningEffort) ? o.reasoningEffort : 'off',
    contextTokens:
      typeof o.contextTokens === 'number' && Number.isFinite(o.contextTokens) && o.contextTokens > 0
        ? o.contextTokens
        : 0,
    chipOrder: Array.isArray(o.chipOrder) ? o.chipOrder.filter((s) => typeof s === 'string') : [],
    panes: parsePanes(o.panes) ?? [],
  }
}

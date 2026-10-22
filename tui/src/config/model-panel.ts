/**
 * `/model` — the panel's state and its keys.
 *
 * Deliberately the same shape as `/config`'s panel: a list under one cursor, a query that
 * filters it, a notice that says why a key did nothing, and NOTHING written until the
 * user picks. The two commands are a bundle — one chooses the provider, this chooses the
 * model of it — so they should be learnable from each other, not two dialects.
 *
 * The only real difference is what a pick MEANS: `/config` moves a pointer between
 * providers, while this names a model — so a pick here is applied to the provider entry
 * the file holds, and (like a provider switch) it lands on the NEXT run.
 */
import { filterModels, knownModels, mergeFetched } from './model-choices.js'
import type { ModelChoice } from './model-choices.js'
import type { ProviderEntry } from './provider-choices.js'

/**
 * What a model name may look like.
 *
 * Deliberately loose — model ids carry slashes, dots, colons and dashes across vendors
 * (`deepseek-ai/DeepSeek-V4.1-Flash`, `claude-sonnet-5:beta`) — but it refuses the two
 * things that CANNOT be one: whitespace, and an unbounded string.
 */
const COULD_BE_MODEL = /^\S{1,128}$/

export interface ModelPanelState {
  /** The provider whose models these are — a model belongs to one provider. */
  provider: ProviderEntry
  /** Everything known so far: in force, preset, then whatever the endpoint added. */
  models: ModelChoice[]
  /** The model in force for this provider. */
  current: string | undefined
  /** The picker's filter. */
  query: string
  cursor: number
  /**
   * The pending pick, or null. Recorded rather than applied: the reducer stays pure and
   * the App performs it, the same rule as every other intent in this app.
   */
  picked: string | null
  /** Why the last key did nothing, or why the endpoint's models are missing. */
  notice: string | null
  /** True while the endpoint is being asked, so the panel can say it is waiting. */
  loading: boolean
}

/** Open it with what is already known — never with a network wait. */
export function openModelPanel(provider: ProviderEntry): ModelPanelState {
  return {
    provider,
    models: knownModels(provider),
    current: provider.model,
    query: '',
    cursor: 0,
    picked: null,
    notice: null,
    loading: true,
  }
}

/** The rows a key can act on: the filtered list. */
export function modelRows(s: ModelPanelState): ModelChoice[] {
  return filterModels(s.models, s.query)
}

/** Keep the cursor on a real row after filtering changed the list under it. */
export function clampModelCursor(s: ModelPanelState): number {
  return Math.min(s.cursor, Math.max(modelRows(s).length - 1, 0))
}

/**
 * The endpoint answered: extend the list, or say why it did not.
 *
 * A failure KEEPS the list it had and reports the reason — an empty screen would make
 * "the endpoint is down" and "this provider offers nothing" look identical, and they
 * need different responses from the user.
 */
export function modelsFetched(
  s: ModelPanelState,
  res: { ok: boolean; models: string[]; reason?: string },
): ModelPanelState {
  if (!res.ok)
    return {
      ...s,
      loading: false,
      notice: res.reason ?? 'the endpoint did not answer',
    }
  return {
    ...s,
    models: mergeFetched(s.models, res.models),
    loading: false,
    // Re-clamped: a longer list does not move the cursor, but a SHORTER one (an endpoint
    // that knows fewer models than the preset did) would leave it past the end.
    cursor: clampModelCursor({ ...s, models: mergeFetched(s.models, res.models) }),
  }
}

export interface ModelKeyResult {
  state: ModelPanelState
  effect?: { kind: 'pick'; model: string } | { kind: 'close' }
}

/** One keystroke. Same keys as the registry and `/config`, so there is one habit. */
export function modelPanelKey(
  s: ModelPanelState,
  key: {
    input?: string
    upArrow?: boolean
    downArrow?: boolean
    return?: boolean
    escape?: boolean
  },
): ModelKeyResult {
  if (key.escape) return { state: s, effect: { kind: 'close' } }

  if (key.upArrow || key.downArrow) {
    const n = modelRows(s).length
    const dir = key.downArrow ? 1 : -1
    return {
      state: {
        ...s,
        cursor: Math.min(Math.max(s.cursor + dir, 0), Math.max(n - 1, 0)),
        notice: null,
      },
    }
  }

  if (key.return) {
    const row = modelRows(s)[s.cursor]
    // A row under the cursor picks — the gesture the /config picker uses, so the two
    // commands are one habit.
    if (row) {
      if (row.id === s.current) return { state: s }
      return {
        state: { ...s, picked: row.id, notice: `${row.id} takes effect on the next turn` },
        effect: { kind: 'pick', model: row.id },
      }
    }
    // Nothing matches, so the typed text IS the model the user wants — the case this
    // exists for: a model the provider offers but neither the preset nor the endpoint
    // reported (a private deployment, or an endpoint that would not answer).
    const typed = s.query.trim()
    if (typed === '') return { state: { ...s, notice: 'type a model name, or clear the filter' } }
    // A model name becomes a request parameter on the next run, and a bad one comes back
    // as a 404 from two layers away. Refusing here costs a keystroke; debugging it there
    // costs an afternoon — the same trade the endpoint check makes in /config's line.
    if (!COULD_BE_MODEL.test(typed))
      return {
        state: {
          ...s,
          notice: `"${typed}" could not be a model name — no spaces, and at most 128 characters`,
        },
      }
    return {
      state: { ...s, picked: typed, notice: `${typed} takes effect on the next turn` },
      effect: { kind: 'pick', model: typed },
    }
  }

  // Backspace arrives as `input` for a plain key, as the rest of the routing expects.
  if (key.input === '\b' || key.input === '') {
    return { state: { ...s, query: s.query.slice(0, -1), cursor: 0, notice: null } }
  }

  if (key.input && key.input.length === 1 && key.input >= ' ') {
    const query = s.query + key.input
    // The cursor returns to the top: the list under it just changed, and keeping the old
    // index would point at whatever happens to be there now.
    const next = { ...s, query, cursor: 0, notice: null }
    return { state: next }
  }

  return { state: s }
}

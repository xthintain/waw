/**
 * What each key does on the `/config` panel.
 *
 * Pure: a state and a key go in, a state and (when there is something to hand the feed)
 * a SIDE EFFECT comes out. The reducer that calls this stays pure; the App performs the
 * effect, which is how the rest of this app already handles intents (`quitRequested`,
 * `resumeRequested`, `pluginOp`).
 *
 * The rules the panel keeps are decided here, which is why they are testable:
 *
 *   · ↑↓ move ONE cursor over settings and providers together;
 *   · `enter` on a provider switches the DRAFT (nothing is written), on a setting opens
 *     its editor or cycles it;
 *   · `x` removes a provider that is not in force, and the LAST provider cannot be
 *     removed — the session always has one;
 *   · `a` opens the picker, `esc` leaves it, and a refusal always says why.
 */
import {
  entryFromChoice,
  parseProviderLine,
  providerChoices,
  filterProviders,
} from './provider-choices.js'
import { actable, clampCursor, isDirty } from './panel-state.js'
import type { PanelState, SettingId } from './panel-state.js'
import { DEFAULT_SHELLS } from '../agent/shell-target.js'

export type PanelEffect =
  /** Hand the draft to the feed: switch the provider / apply the settings. */
  | { kind: 'apply'; active: string }
  /** Write the draft to config.json. */
  | { kind: 'save' }
  /** Change a setting the feed reads per call or per frame. */
  | { kind: 'setting'; id: SettingId; value: string }
  /** Close the panel. */
  | { kind: 'close' }

export interface KeyResult {
  state: PanelState
  effect?: PanelEffect
}

/** The next value in a cycle, or the first when the current one is unknown. */
function cycle(values: readonly string[], current: string): string {
  const i = values.indexOf(current)
  return values[(i + 1) % values.length] ?? values[0]!
}

const LEADINGS = ['1', '1.5', '2']

/** Palette variants the panel cycles through; `auto` detects at boot. */
const THEMES = ['auto', 'dark', 'light'] as const
const TOGGLES = ['on', 'off'] as const
const THRESHOLDS = ['70%', '85%', '90%'] as const

/**
 * The value a setting cycles to. Exported so the panel and its tests agree.
 *
 * `shells` is a parameter rather than a constant because the list is per-platform:
 * cycling to `cmd` on Linux (or `zsh` on Windows) would offer a shell this machine
 * cannot spawn, and picking it would leave the tool unable to run anything.
 */
export function nextSettingValue(
  id: SettingId,
  current: string,
  shells: readonly string[] = DEFAULT_SHELLS,
): string {
  switch (id) {
    case 'shell':
      return cycle(shells, current)
    case 'leading':
      return cycle(LEADINGS, current)
    case 'theme':
      return cycle(THEMES, current)
    case 'autoCompact':
      return cycle(TOGGLES, current)
    case 'threshold':
      return cycle(THRESHOLDS, current)
    case 'apiKey':
      return current
    default:
      return current
  }
}

/** The row under the cursor, if it acts on anything. */
function underCursor(s: PanelState) {
  return actable(s)[s.cursor] ?? null
}

/**
 * One keystroke.
 *
 * `key` is the normalized input (`k.input` for a letter, plus the named keys), the same
 * shape the rest of the key routing uses.
 */
export function panelKey(
  s: PanelState,
  key: {
    input?: string
    upArrow?: boolean
    downArrow?: boolean
    return?: boolean
    escape?: boolean
  },
): KeyResult {
  // ── the picker owns the keys while it is open (frame C) ────────────────────
  if (s.picker) {
    if (key.escape) return { state: { ...s, picker: null } }
    if (key.upArrow || key.downArrow) {
      const shown = filterProviders(providerChoices(), s.picker.query)
      const dir = key.downArrow ? 1 : -1
      const cursor = Math.min(Math.max(s.picker.cursor + dir, 0), Math.max(shown.length - 1, 0))
      return { state: { ...s, picker: { ...s.picker, cursor, notice: null } } }
    }
    if (key.return) {
      const shown = filterProviders(providerChoices(), s.picker.query)
      const choice = shown[s.picker.cursor]
      if (choice) {
        // A pick joins the LIST; the provider in force is unchanged — adding one and
        // switching to it are two decisions, and the panel keeps them apart.
        const entry = entryFromChoice(choice)
        if (s.draft.providers.some((p) => p.id === entry.id))
          return {
            state: {
              ...s,
              picker: { ...s.picker, notice: `"${entry.id}" is already in the list` },
            },
          }
        return {
          state: {
            ...s,
            draft: { ...s.draft, providers: [...s.draft.providers, entry] },
            picker: null,
            notice: `added ${entry.id} — it is not in force until you switch to it`,
          },
        }
      }
      // No preset under the cursor: the typed line is the way through.
      const parsed = parseProviderLine(s.picker.query)
      if (!parsed.ok) return { state: { ...s, picker: { ...s.picker, notice: parsed.error } } }
      if (s.draft.providers.some((p) => p.id === parsed.entry.id))
        return {
          state: {
            ...s,
            picker: { ...s.picker, notice: `"${parsed.entry.id}" is already in the list` },
          },
        }
      return {
        state: {
          ...s,
          draft: { ...s.draft, providers: [...s.draft.providers, parsed.entry] },
          picker: null,
          notice: `added ${parsed.entry.id} — it is not in force until you switch to it`,
        },
      }
    }
    if (key.input === 'backspace' || key.input === '' || key.input === '\b') {
      return {
        state: { ...s, picker: { ...s.picker, query: s.picker.query.slice(0, -1), notice: null } },
      }
    }
    if (key.input && key.input.length === 1 && key.input >= ' ') {
      return {
        state: { ...s, picker: { ...s.picker, query: s.picker.query + key.input, notice: null } },
      }
    }
    return { state: s }
  }

  // ── the panel itself ──────────────────────────────────────────────────────
  if (key.escape) return { state: s, effect: { kind: 'close' } }

  if (key.upArrow || key.downArrow) {
    // ONE list, settings and providers together: a cursor per section would stop at
    // the heading and make the providers unreachable by ↑↓.
    const n = actable(s).length
    const dir = key.downArrow ? 1 : -1
    const cursor = Math.min(Math.max(s.cursor + dir, 0), Math.max(n - 1, 0))
    return { state: { ...s, cursor, notice: null } }
  }

  const row = underCursor(s)

  if (key.return) {
    if (row?.kind === 'provider') {
      // Switching is a DRAFT change: it moves the ● immediately so the pending state is
      // visible, and only `s` hands it to the feed.
      if (row.id === s.draft.active) return { state: s }
      return {
        state: {
          ...s,
          draft: { ...s.draft, active: row.id },
          notice: `${row.id} takes effect on the next turn`,
        },
        effect: { kind: 'apply', active: row.id },
      }
    }
    if (row?.kind === 'setting') {
      // Not a cycler: pressing enter used to be a silent no-op on this row. Say
      // where a key actually comes from instead of nothing.
      if (row.setting.id === 'apiKey') {
        return { state: { ...s, notice: 'the api key is entered with a when adding a provider' } }
      }
      const value = nextSettingValue(row.setting.id, row.setting.value)
      if (value === row.setting.value) return { state: s }
      const settings = s.settings.map((x) =>
        x.id === row.setting.id ? { ...x, value, from: undefined } : x,
      )
      return {
        state: { ...s, settings },
        // Reported per setting: shell and leading are in force at once, the compaction
        // pair on the next run, and the panel says which in its footer.
        effect: { kind: 'setting', id: row.setting.id, value },
      }
    }
    return { state: s }
  }

  if (key.input === 'a') {
    return { state: { ...s, picker: { query: '', cursor: 0, notice: null }, notice: null } }
  }

  if (key.input === 's') {
    if (!isDirty(s)) return { state: { ...s, notice: 'nothing to save' } }
    return {
      state: { ...s, live: structuredClone(s.draft), notice: 'saved' },
      effect: { kind: 'save' },
    }
  }

  if (key.input === 'x') {
    if (row?.kind !== 'provider') return { state: { ...s, notice: null } }
    // The provider in force is not removable here: switching away first is the
    // deliberate act, and `x` should never be the key that changes which provider runs.
    if (row.active)
      return {
        state: { ...s, notice: 'switch away first — the active provider cannot be removed' },
      }
    if (s.draft.providers.length <= 1)
      return { state: { ...s, notice: 'the last provider cannot be removed' } }
    const providers = s.draft.providers.filter((p) => p.id !== row.id)
    return {
      state: {
        ...s,
        draft: { ...s.draft, providers },
        cursor: clampCursor({ ...s, draft: { ...s.draft, providers } }),
      },
    }
  }

  return { state: s }
}

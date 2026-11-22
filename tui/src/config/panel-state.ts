/**
 * The `/config` panel's state, and the ONE cursor that walks it.
 *
 * The panel is a table with two sections (settings, then providers) and a nested
 * picker (frame C) that opens over it. Two things about the shape are load-bearing:
 *
 *   · ONE cursor index over the WHOLE flattened list, sections included. A cursor per
 *     section would stop at the boundary and make the rows below unreachable by ↑↓ —
 *     the mistake the plugin registry already had to fix, and the reason `rows()` here
 *     is the single source both the reducer and the component address.
 *   · a CHANGE is a draft, not a write. The panel holds what the session is doing now
 *     and what the user has asked for, and only `s` hands the draft to the feed. That
 *     is what lets `esc` abandon a switch, and it is why nothing here touches the
 *     filesystem.
 */
import { activeProvider, readProviders } from './provider-choices.js'
import type { ProviderList } from './provider-choices.js'

/** A setting the panel can change, in the order it draws them. */
export type SettingId = 'shell' | 'leading' | 'theme' | 'autoCompact' | 'threshold' | 'apiKey'

export interface SettingRow {
  id: SettingId
  label: string
  value: string
  /**
   * WHICH timing group the row belongs to, carried as DATA rather than decided by the
   * renderer. The group is the panel's central promise ("I changed it — why is nothing
   * different?"), so it belongs next to the setting that makes it true, and a renderer
   * that inferred it from the id could disagree with the feed that applies it.
   */
  when: 'now' | 'next'
  /** Where the value came from, when that is worth saying (the exception, not the norm). */
  from?: 'env'
  /** True when the row is a free-text field rather than a cycler. */
  editing?: boolean
}

export interface PanelState {
  /** What is in force, as the feed reports it. */
  live: ProviderList
  /** What the user has asked for — the same shape, so a switch is one field. */
  draft: ProviderList
  /** Settings, already formatted for the row they belong to. */
  settings: SettingRow[]
  /**
   * The open picker (frame C), or null. A picker REPLACES the cursor's targets rather
   * than nesting a second cursor inside the list: two cursors on one screen is how a
   * user loses track of which one a key will move.
   */
  picker: { query: string; cursor: number; notice: string | null } | null
  cursor: number
  /** Text being typed into the focused row, or null. */
  editing: string | null
  /** Why the last key did nothing, or null. */
  notice: string | null
}

/** One line of the panel, as the cursor sees it. */
export type PanelRow =
  | { kind: 'section'; label: string }
  | { kind: 'setting'; setting: SettingRow }
  | { kind: 'provider'; id: string; active: boolean; was: boolean }

/** The shell and the environment-supplied fields the panel must not claim to own. */
export interface PanelContext {
  shell: string
  shellFromEnv: boolean
  apiKeyFromEnv: boolean
  leading: string
  /** 'auto' | 'dark' | 'light' — the palette in force. */
  theme: string
  autoCompact: string
  threshold: string
}

/**
 * The rows the cursor walks, grouped by WHEN each one lands.
 *
 * Two heads, in this order — "applies now" then "applies next turn" — because the
 * grouping is the panel's central promise and a row drawn under the wrong head is a
 * lie about when the change takes effect. The heads come from `SettingRow.when`, so
 * adding a setting cannot put it in the wrong group by being listed in the wrong place.
 *
 * Section heads are NOT cursor targets: a cursor that lands on a heading is a cursor on
 * nothing, and every key would then need a special case. They are drawn, but skipped.
 */
export function rows(s: PanelState): PanelRow[] {
  const out: PanelRow[] = []
  const now = s.settings.filter((x) => x.when === 'now')
  const next = s.settings.filter((x) => x.when === 'next')
  if (now.length > 0) {
    out.push({ kind: 'section', label: 'applies now' })
    for (const setting of now) out.push({ kind: 'setting', setting })
  }
  out.push({ kind: 'section', label: 'applies next turn' })
  for (const setting of next) out.push({ kind: 'setting', setting })
  out.push({ kind: 'section', label: 'provider' })
  for (const p of s.draft.providers) {
    out.push({
      kind: 'provider',
      id: p.id,
      active: p.id === s.draft.active,
      was: p.id === s.live.active && p.id !== s.draft.active,
    })
  }
  return out
}

/**
 * The rows a KEY can act on — the same list minus the headings.
 *
 * Kept separate from `rows()` so the cursor's bound and the drawing can never
 * disagree: the component draws `rows()` and highlights the n-th ACTABLE row.
 */
export function actable(s: PanelState): PanelRow[] {
  return rows(s).filter((r) => r.kind !== 'section')
}

/** Keep the cursor on a real row after the list under it changed. */
export function clampCursor(s: PanelState): number {
  return Math.min(s.cursor, Math.max(actable(s).length - 1, 0))
}

/** Build the panel from what the feed reports. */
export function openPanel(llm: Parameters<typeof readProviders>[0], ctx: PanelContext): PanelState {
  const live = readProviders(llm)
  // A COPY for the draft: the panel must be able to abandon a switch, and sharing the
  // array would make `esc` a no-op.
  const draft: ProviderList = {
    active: live.active,
    providers: live.providers.map((p) => ({ ...p })),
  }
  const settings: SettingRow[] = [
    // Read per call (shell) and per frame (leading, palette): in force at once.
    {
      id: 'shell',
      label: 'shell',
      value: ctx.shell,
      when: 'now',
      ...(ctx.shellFromEnv ? { from: 'env' as const } : {}),
    },
    { id: 'leading', label: 'body leading', value: ctx.leading, when: 'now' },
    {
      id: 'theme',
      label: 'palette',
      value: ctx.theme,
      when: 'now',
    },
    // The kernel holds these and reads them at the start of a run.
    { id: 'autoCompact', label: 'auto compact', value: ctx.autoCompact, when: 'next' },
    { id: 'threshold', label: 'threshold', value: ctx.threshold, when: 'next' },
    // The key belongs to the DRAFT's provider, so it sits in the next-turn group and
    // moves when a switch does — which is why it is derived rather than read from file.
    keyRow(draft, ctx.apiKeyFromEnv),
  ]
  return { live, draft, settings, picker: null, cursor: 0, editing: null, notice: null }
}

/** The provider the panel would hand the feed, or undefined when there are none. */
export function draftProvider(s: PanelState) {
  return activeProvider(s.draft)
}

/** Has the user changed anything worth saving? */
export function isDirty(s: PanelState): boolean {
  return JSON.stringify(s.draft) !== JSON.stringify(s.live)
}

/**
 * The API key row for a provider list — never the key itself, only that it is set.
 *
 * Takes the LIST rather than a `PanelState` so `openPanel` can build it while the state
 * is still being assembled (and so there is no state-shaped hole to fill in a test).
 */
export function keyRow(draft: ProviderList, fromEnv: boolean): SettingRow {
  const p = activeProvider(draft)
  return {
    // Its OWN id, not the palette's: sharing `theme` made a palette cycle rewrite
    // this row too, so the panel claimed the key was "dark". The cursor can rest
    // here, but the value is not a cycler — the picker's line is where a key is
    // entered.
    id: 'apiKey',
    label: 'api key',
    value: p?.apiKey ? '•••••• set' : 'not set',
    when: 'next',
    ...(fromEnv ? { from: 'env' as const } : {}),
  }
}

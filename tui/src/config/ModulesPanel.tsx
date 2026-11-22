/**
 * `/modules` — what the program is made of, and what state each part is in.
 *
 * WHY THIS PANEL MATTERS MORE THAN MOST
 *
 * The module set is not a property of the build any more: `coreManager` is a
 * plugin a user edits, and `bootstrap` falls back to the built-ins when that
 * plugin is missing or broken. Both of those facts are invisible from the
 * outside — a session running on the fallback looks exactly like one running on
 * the manager, right up until the user wonders why their edit did nothing.
 *
 * So the panel's first job is to say WHICH set is in force and, when it is the
 * fallback, WHY. That is the one piece of information nothing else in the UI
 * carries.
 *
 * The second job is the grouping. `conversation` and `tools` are units because
 * their members share state, and a flat list would hide that — a user who turns
 * off `compaction` is changing what the conversation is, and the layout should
 * say so before they do it.
 *
 * Rows are one string each, like every other panel here: Ink drops the padding
 * between sibling `<Text>` nodes, so a table assembled from parts is not a table.
 */
import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import { at, COLS } from './panel-columns.js'
import type { ModuleStatus } from '../core/registry.js'
import { windowRowRange } from '../lib/window-rows.js'
import { theme } from '../theme.js'

/** One group as the panel draws it: a heading and its members. */
export interface ModuleGroupView {
  id: string
  summary: string
  members: ModuleStatus[]
}

/** A module the manager declared but no group claims. */
export interface ModulesView {
  /** Which module the cursor is on, so the row can show it. */
  cursorId?: string
  /** A refusal from the last toggle, worth showing rather than swallowing. */
  notice?: string | null
  /** Where the set came from, and why — the panel's most important line. */
  via: 'manager' | 'fallback'
  reason: string
  groups: ModuleGroupView[]
  /** Modules in no group, drawn after the groups. */
  loose: ModuleStatus[]
}

/**
 * Sort the flat module list into groups plus the remainder.
 *
 * Kept out of the component so it can be tested without a terminal — the UI is
 * the one place this repo cannot assert on quickly.
 */
export function groupModules(
  modules: ModuleStatus[],
  groups: Array<{ id: string; summary: string; members: string[] }>,
): ModulesView['groups'] {
  const byId = new Map(modules.map((m) => [m.id, m]))
  return groups
    .map((g) => ({
      id: g.id,
      summary: g.summary,
      // Filtered, not looked up blindly: a group naming a module that is not in
      // the set is a claim that failed, and drawing a blank row for it would
      // hide the failure rather than show it.
      members: g.members
        .map((id) => byId.get(id))
        .filter((m): m is ModuleStatus => m !== undefined),
    }))
    .filter((g) => g.members.length > 0)
}

/** Modules that no group claims, in registration order. */
export function looseModules(
  modules: ModuleStatus[],
  groups: Array<{ members: string[] }>,
): ModuleStatus[] {
  const claimed = new Set(groups.flatMap((g) => g.members))
  return modules.filter((m) => !claimed.has(m.id))
}

/** One module row: cursor, id, and whether it is on. */
function ModuleRow({ m, selected }: { m: ModuleStatus; selected: boolean }) {
  // A required module still reads as fixed, because it is — but it is now
  // SELECTABLE, because `setEnabled` is the thing that refuses it and the user
  // deserves to see the refusal rather than a key that silently does nothing.
  // Showing it as un-selectable would hide the rule; showing the rule is the
  // point.
  const state = m.enabled ? 'on' : 'off'
  const colour = m.enabled ? theme.ok : theme.warn
  return (
    <Text wrap="truncate">
      <Text color={selected ? theme.accent : theme.dim}>{selected ? '  › ' : '    '}</Text>
      <Text color={m.enabled ? theme.ink : theme.dim} bold={selected}>
        {at(22, m.id, 6)}
      </Text>
      <Text color={colour}>{at(28, state, 22)}</Text>
      <Text color={theme.dim}>{m.required ? 'required' : 'optional'}</Text>
    </Text>
  )
}

export function ModulesPanel({
  view,
  maxRows,
}: {
  view: ModulesView
  /** Rows the overlay can give the panel, header and notice lines included. */
  maxRows?: number
}) {
  const total = view.groups.reduce((n, g) => n + g.members.length, 0) + view.loose.length
  const on = [...view.groups.flatMap((g) => g.members), ...view.loose].filter(
    (m) => m.enabled,
  ).length

  // One array of drawn lines, so the cursor-following window is arithmetic on
  // ROWS rather than a guess about how many group Boxes fit. A group heading and
  // the blank line that separates it from the next group are lines too.
  const lines: { key: string; node: ReactNode; selected: boolean }[] = []
  const pushGroup = (key: string, heading: ReactNode, members: ModuleStatus[]): void => {
    lines.push({
      key: `h:${key}`,
      node: heading,
      selected: false,
    })
    for (const m of members) {
      lines.push({
        key: `m:${m.id}`,
        node: <ModuleRow m={m} selected={m.id === view.cursorId} />,
        selected: m.id === view.cursorId,
      })
    }
    lines.push({ key: `gap:${key}`, node: <Text> </Text>, selected: false })
  }

  for (const g of view.groups) {
    pushGroup(
      g.id,
      <Text wrap="truncate">
        <Text color={theme.accent}>{'  ' + g.id}</Text>
        <Text color={theme.dim}>{'   ' + g.summary}</Text>
      </Text>,
      g.members,
    )
  }
  if (view.loose.length > 0) {
    // Not called "other": these are modules no group claims, which is a statement
    // about the grouping rather than about the modules.
    pushGroup('ungrouped', <Text color={theme.dim}>{'  ungrouped'}</Text>, view.loose)
  }

  const selectedLine = lines.findIndex((l) => l.selected)
  // header (2 rows incl. its margin) + reason (2) + notice (2).
  const reserved = 2 + (view.via === 'fallback' && view.reason ? 2 : 0) + (view.notice ? 2 : 0)
  const budget = maxRows === undefined ? Number.MAX_SAFE_INTEGER : Math.max(1, maxRows - reserved)
  const range =
    maxRows === undefined
      ? { start: 0, end: lines.length }
      : windowRowRange(
          lines.map(() => 1),
          selectedLine,
          budget,
        )
  const shown = lines.slice(range.start, range.end)

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text color={theme.think}>{'◇ '}</Text>
        <Text bold color={theme.ink}>
          {'modules'}
        </Text>
        <Text color={theme.dim}>{`   ${on}/${total} on   `}</Text>
        {/* WHICH set is in force. A fallback is not an error — the program runs
            either way — but it means the file the user edited is not the file
            that ran, which they cannot deduce from the program working. */}
        <Text color={view.via === 'manager' ? theme.ok : theme.warn}>
          {view.via === 'manager' ? 'coreManager' : 'built-in fallback'}
        </Text>
      </Box>

      {view.via === 'fallback' && view.reason ? (
        <Box marginBottom={1}>
          <Text color={theme.warn}>{' '.repeat(COLS.label) + view.reason}</Text>
        </Box>
      ) : null}

      {shown.map((line) => (
        <Box key={line.key} flexDirection="column">
          {line.node}
        </Box>
      ))}

      {/* A refusal, in full. The registry's own words, not a rewritten summary:
          the reason names the module that needs this one, and paraphrasing it
          would lose the only part the user can act on. */}
      {view.notice ? (
        <Box marginTop={1}>
          <Text color={theme.warn}>{' '.repeat(COLS.cursor) + view.notice}</Text>
        </Box>
      ) : null}
    </Box>
  )
}

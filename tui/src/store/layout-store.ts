import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolveConfigDir } from '../config/index.js'
import { parsePanes } from '../config/session-config.js'
import type { PaneMeta } from '../isolated/layout-model.js'

/** The subset of layout the user reorders, persisted across runs. */
export interface PersistedLayout {
  chipOrder: string[]
  panes: PaneMeta[]
}

// Same directory as config.json (honours TUI_CONFIG_DIR). It used to hardcode
// `homedir()`, so the two config files could live in different places — one of
// the loose ends of having three separate configuration homes.
const filePath = () => join(resolveConfigDir(), 'layout.json')

/** Load the persisted layout, or `null` when absent / corrupt. */
export function loadLayout(): PersistedLayout | null {
  try {
    const raw = JSON.parse(readFileSync(filePath(), 'utf8')) as {
      chipOrder?: unknown
      panes?: unknown
    }
    const chipOrder = Array.isArray(raw.chipOrder)
      ? (raw.chipOrder.filter((s) => typeof s === 'string') as string[])
      : undefined
    const panes = parsePanes(raw.panes) ?? undefined
    if (!chipOrder && !panes) return null
    return { chipOrder: chipOrder ?? [], panes: panes ?? [] }
  } catch {
    return null
  }
}

/** Persist the layout. Failures are non-fatal for the frontend (best-effort). */
export function saveLayout(l: PersistedLayout): void {
  try {
    mkdirSync(resolveConfigDir(), { recursive: true })
    writeFileSync(filePath(), JSON.stringify(l, null, 2))
  } catch {
    /* ignore — persistence is best-effort */
  }
}

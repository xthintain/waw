import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { Edge, PaneMeta } from '../isolated/layout-model.js'

/** The subset of layout the user reorders, persisted across runs. */
export interface PersistedLayout {
  chipOrder: string[]
  panes: PaneMeta[]
}

const filePath = () => join(homedir(), '.waw', 'tui', 'layout.json')

function isValidEdge(v: unknown): v is Edge {
  return v === 'left' || v === 'right' || v === 'bottom'
}

function sanitize(panes: unknown): PaneMeta[] | undefined {
  if (!Array.isArray(panes)) return undefined
  const out: PaneMeta[] = []
  for (const p of panes) {
    if (!p || typeof p.id !== 'string' || typeof p.title !== 'string') continue
    const edge = p.edge !== undefined && isValidEdge(p.edge) ? p.edge : undefined
    out.push({ id: p.id, title: p.title, ...(edge ? { edge } : {}) })
  }
  return out
}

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
    const panes = sanitize(raw.panes)
    if (!chipOrder && !panes) return null
    return { chipOrder: chipOrder ?? [], panes: panes ?? [] }
  } catch {
    return null
  }
}

/** Persist the layout. Failures are non-fatal for the frontend (best-effort). */
export function saveLayout(l: PersistedLayout): void {
  try {
    const dir = join(homedir(), '.waw', 'tui')
    mkdirSync(dir, { recursive: true })
    writeFileSync(filePath(), JSON.stringify(l, null, 2))
  } catch {
    /* ignore — persistence is best-effort */
  }
}

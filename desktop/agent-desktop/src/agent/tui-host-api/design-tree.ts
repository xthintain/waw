// TUI host API — the design tree's read / confirm / reject routes.
//
// Confirmation is the user's half of the mechanism: the model can only move a
// node to `awaiting_confirmation`, and these two calls are the only way it
// becomes `done` or goes back to work.
import type { DesignTree } from '@waw/shared-types'
import { getTuiHostBase, post } from '../tui-host-transport'

const base = (): string => getTuiHostBase()

export async function tuiDesignTreeRead(sessionId: string): Promise<DesignTree | null> {
  try {
    const res = await fetch(`${base()}/design-tree?sessionId=${encodeURIComponent(sessionId)}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; tree?: DesignTree | null }
    return data.ok ? (data.tree ?? null) : null
  } catch {
    return null
  }
}

export interface TuiDesignTreeMutationResult {
  ok: boolean
  tree?: DesignTree | null
  message?: string
}

export async function tuiDesignTreeUpdate(input: {
  sessionId: string
  nodeId: string
  tag?: string
  title?: string
  dependsOn?: string[]
}): Promise<TuiDesignTreeMutationResult> {
  const r = await post<{ tree?: DesignTree | null }>('/design-tree/update', input)
  return { ok: r.ok, tree: r.tree, message: r.message }
}

export async function tuiDesignTreeRunStart(input: {
  sessionId: string
  maxConcurrent?: number
  testCommand?: string
}): Promise<TuiDesignTreeMutationResult> {
  const r = await post<{ tree?: DesignTree | null }>('/design-tree/run', input)
  return { ok: r.ok, tree: r.tree, message: r.message }
}

export async function tuiDesignTreeRunCancel(input: {
  sessionId: string
}): Promise<TuiDesignTreeMutationResult> {
  const r = await post<{ tree?: DesignTree | null }>('/design-tree/run/cancel', input)
  return { ok: r.ok, tree: r.tree, message: r.message }
}

export async function tuiDesignTreeConfirm(input: {
  sessionId: string
  nodeId: string
}): Promise<TuiDesignTreeMutationResult> {
  const r = await post<{ tree?: DesignTree | null }>('/design-tree/confirm', input)
  return { ok: r.ok, tree: r.tree, message: r.message }
}

export async function tuiDesignTreeReject(input: {
  sessionId: string
  nodeId: string
  note?: string
}): Promise<TuiDesignTreeMutationResult> {
  const r = await post<{ tree?: DesignTree | null }>('/design-tree/reject', input)
  return { ok: r.ok, tree: r.tree, message: r.message }
}

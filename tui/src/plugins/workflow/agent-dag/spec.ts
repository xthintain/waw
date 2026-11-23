/**
 * The data contract behind the `AgentDag` node.
 *
 * The workflow graph stays static: this spec is the one input that changes per
 * run. It is deliberately data, not a second graph language — units, their
 * prompts and their dependencies. Everything here is validated before the first
 * child turn, because a bad spec must fail as a run, not as N confusing agent
 * failures.
 */
import type { TuiAgentDagSpec, TuiAgentDagUnit } from '@waw/shared-types'

export const AGENT_DAG_MAX_UNITS = 100
export const AGENT_DAG_MAX_PROMPT_BYTES = 200_000
export const AGENT_DAG_MAX_ATTEMPTS = 5
export const AGENT_DAG_MAX_CONCURRENT = 6
export const AGENT_DAG_DEFAULT_CONCURRENT = 3
export const AGENT_DAG_DEFAULT_ATTEMPTS = 2

export type AgentDagSpecResult = { ok: true; spec: TuiAgentDagSpec } | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** A `[nodeId, slot]` wire must never be mistaken for a dependency list. */
function hasGraphLinkShape(value: unknown): boolean {
  if (Array.isArray(value)) {
    if (
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'number' &&
      Number.isInteger(value[1])
    ) {
      return true
    }
    return value.some(hasGraphLinkShape)
  }
  if (isRecord(value)) return Object.values(value).some(hasGraphLinkShape)
  return false
}

export function normalizeAgentDagConcurrency(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return AGENT_DAG_DEFAULT_CONCURRENT
  }
  return Math.min(AGENT_DAG_MAX_CONCURRENT, Math.max(1, Math.trunc(value)))
}

function parseUnit(
  raw: unknown,
  index: number,
): { ok: true; unit: TuiAgentDagUnit } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: `units[${index}] must be an object` }
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id) return { ok: false, error: `units[${index}].id required` }
  const prompt = typeof raw.prompt === 'string' ? raw.prompt : ''
  if (!prompt.trim()) return { ok: false, error: `unit ${id}: prompt required` }
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined

  let dependsOn: string[] | undefined
  if (raw.dependsOn !== undefined) {
    if (!Array.isArray(raw.dependsOn)) {
      return { ok: false, error: `unit ${id}: dependsOn must be an array` }
    }
    const deps: string[] = []
    for (const dep of raw.dependsOn) {
      if (typeof dep !== 'string' || !dep.trim()) {
        return { ok: false, error: `unit ${id}: dependsOn entries must be non-empty ids` }
      }
      deps.push(dep.trim())
    }
    dependsOn = [...new Set(deps)]
  }

  const maxAttempts =
    raw.maxAttempts === undefined
      ? undefined
      : typeof raw.maxAttempts === 'number' && Number.isFinite(raw.maxAttempts)
        ? Math.min(AGENT_DAG_MAX_ATTEMPTS, Math.max(1, Math.trunc(raw.maxAttempts)))
        : null
  if (maxAttempts === null) {
    return { ok: false, error: `unit ${id}: maxAttempts must be a number` }
  }
  if (raw.requireVerdict !== undefined && typeof raw.requireVerdict !== 'boolean') {
    return { ok: false, error: `unit ${id}: requireVerdict must be boolean` }
  }

  return {
    ok: true,
    unit: {
      id,
      ...(title ? { title } : {}),
      prompt,
      ...(dependsOn ? { dependsOn } : {}),
      ...(maxAttempts !== undefined ? { maxAttempts } : {}),
      ...(raw.requireVerdict !== undefined ? { requireVerdict: raw.requireVerdict } : {}),
    },
  }
}

export function parseAgentDagSpec(raw: unknown): AgentDagSpecResult {
  if (!isRecord(raw)) return { ok: false, error: 'AgentDag spec must be an object' }
  if (raw.version !== 1) return { ok: false, error: 'AgentDag spec.version must be 1' }
  if (!Array.isArray(raw.units)) {
    return { ok: false, error: 'AgentDag spec.units must be an array' }
  }
  if (raw.units.length === 0 && raw.allowEmpty !== true) {
    return {
      ok: false,
      error: 'AgentDag spec.units is empty (set allowEmpty for integrate-only runs)',
    }
  }
  if (raw.allowEmpty !== undefined && typeof raw.allowEmpty !== 'boolean') {
    return { ok: false, error: 'AgentDag spec.allowEmpty must be boolean' }
  }
  if (raw.units.length > AGENT_DAG_MAX_UNITS) {
    return { ok: false, error: `AgentDag spec.units exceeds ${AGENT_DAG_MAX_UNITS}` }
  }
  if (hasGraphLinkShape(raw)) {
    return { ok: false, error: 'AgentDag spec must not contain [nodeId, slot] links' }
  }

  const units: TuiAgentDagUnit[] = []
  const ids = new Set<string>()
  let bytes = 0
  for (let i = 0; i < raw.units.length; i += 1) {
    const parsed = parseUnit(raw.units[i], i)
    if (!parsed.ok) return parsed
    if (ids.has(parsed.unit.id)) {
      return { ok: false, error: `duplicate unit id: ${parsed.unit.id}` }
    }
    ids.add(parsed.unit.id)
    bytes += Buffer.byteLength(parsed.unit.prompt, 'utf8')
    units.push(parsed.unit)
  }
  if (bytes > AGENT_DAG_MAX_PROMPT_BYTES) {
    return {
      ok: false,
      error: `AgentDag unit prompts exceed ${AGENT_DAG_MAX_PROMPT_BYTES} bytes`,
    }
  }

  const byId = new Map(units.map((unit) => [unit.id, unit]))
  for (const unit of units) {
    for (const dep of unit.dependsOn ?? []) {
      if (dep === unit.id) return { ok: false, error: `unit ${unit.id} depends on itself` }
      if (!byId.has(dep)) {
        return { ok: false, error: `unit ${unit.id} depends on missing unit ${dep}` }
      }
    }
  }
  if (hasCycle(units)) return { ok: false, error: 'AgentDag spec.units contains a cycle' }

  const context = typeof raw.context === 'string' ? raw.context : undefined
  return {
    ok: true,
    spec: {
      version: 1,
      ...(context ? { context } : {}),
      ...(raw.allowEmpty === true ? { allowEmpty: true } : {}),
      maxConcurrent: normalizeAgentDagConcurrency(raw.maxConcurrent),
      units,
    },
  }
}

function hasCycle(units: readonly TuiAgentDagUnit[]): boolean {
  const indeg = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const unit of units) {
    indeg.set(unit.id, unit.dependsOn?.length ?? 0)
    adj.set(unit.id, [])
  }
  for (const unit of units) {
    for (const dep of unit.dependsOn ?? []) adj.get(dep)!.push(unit.id)
  }
  const queue = [...indeg].filter(([, n]) => n === 0).map(([id]) => id)
  let visited = 0
  while (queue.length > 0) {
    const id = queue.shift()!
    visited += 1
    for (const next of adj.get(id) ?? []) {
      const n = (indeg.get(next) ?? 0) - 1
      indeg.set(next, n)
      if (n === 0) queue.push(next)
    }
  }
  return visited !== units.length
}

/**
 * A session's plan snapshot: `<configDir>/plan-snapshots/<sessionId>.json`.
 *
 * The plan itself lives under the workspace root (`.waw/plans/<sessionId>.json`),
 * but that root is a launch-time choice: an installed host bundle, the repo's
 * `tui/`, or whatever `WAW_WS_ROOT` names. A conversation opened by a differently
 * launched host therefore looks planless, and a plan file that was never written
 * in this root cannot drive pursuit. This copy rides with the conversation's
 * other state (configDir, moved by TUI_CONFIG_DIR), so the todos can be put back
 * where the current host looks for them.
 *
 * The rule for restoring is deliberately narrow: only an ACTIVE plan comes back.
 * `done`, `paused` and `cleared` mean the work was ended — by the model, or by
 * the user — and a snapshot must never resurrect them.
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readJsonQuarantining, sessionKey, writeJsonAtomic } from '../session-file.js'
import { readPlan, writePlan, type Plan } from './store.js'

export interface PlanSnapshotFile {
  version: 1
  sessionId: string
  savedAt: string
  /** `null` records a cleared plan, so an older active snapshot cannot win. */
  plan: Plan | null
}

export function planSnapshotDir(configDir: string): string {
  return join(configDir, 'plan-snapshots')
}

export function planSnapshotFile(configDir: string, sessionId?: string): string {
  return join(planSnapshotDir(configDir), `${sessionKey(sessionId)}.json`)
}

export interface PlanSnapshotStore {
  save(plan: Plan | null, sessionId?: string): Promise<void>
  read(sessionId?: string): Promise<Plan | null>
  /** Every snapshot whose plan is still active — the restore candidates. */
  active(): Promise<Array<{ sessionId: string; plan: Plan }>>
}

export function createPlanSnapshotStore(configDir: string): PlanSnapshotStore {
  const dir = planSnapshotDir(configDir)
  const file = (sessionId?: string) => join(dir, `${sessionKey(sessionId)}.json`)

  return {
    async save(plan, sessionId) {
      const key = sessionKey(sessionId)
      const body: PlanSnapshotFile = {
        version: 1,
        sessionId: key,
        savedAt: new Date().toISOString(),
        plan,
      }
      await writeJsonAtomic(file(key), body)
    },
    async read(sessionId) {
      const body = await readJsonQuarantining<PlanSnapshotFile>(file(sessionId))
      return body?.plan ?? null
    },
    async active() {
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        return []
      }
      const rows: Array<{ sessionId: string; plan: Plan }> = []
      for (const name of names) {
        if (!name.endsWith('.json')) continue
        const body = await readJsonQuarantining<PlanSnapshotFile>(join(dir, name))
        if (!body?.plan || body.plan.status !== 'active') continue
        rows.push({ sessionId: name.slice(0, -'.json'.length), plan: body.plan })
      }
      return rows
    },
  }
}

/**
 * Put back every active plan this workspace root is missing.
 *
 * Disk wins: a plan that exists here is the current truth (it may be newer than
 * the snapshot), so only a missing file is restored. Returns the session ids it
 * wrote, which the host logs — a silent restore would hide exactly the root
 * mismatch this exists to repair.
 */
export async function restorePlanSnapshots(
  workspaceRoot: string,
  configDir: string,
): Promise<string[]> {
  const store = createPlanSnapshotStore(configDir)
  const restored: string[] = []
  for (const row of await store.active()) {
    const existing = await readPlan(workspaceRoot, row.sessionId)
    if (existing) continue
    await writePlan(workspaceRoot, row.plan)
    restored.push(row.sessionId)
  }
  return restored
}

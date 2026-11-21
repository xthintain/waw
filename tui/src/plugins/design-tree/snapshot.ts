/**
 * A session's design tree snapshot: `<configDir>/design-snapshots/<sessionId>.json`.
 *
 * The authoritative copy lives under the workspace root, which is a launch-time
 * choice (installed bundle, the repo's `tui/`, `WAW_WS_ROOT`). The desktop app
 * survives a forced kill or a crash by reconnecting to a host that may have been
 * started with a different root; this copy rides with the conversation's other
 * state (configDir) so the tree — including confirmation and display state —
 * comes back exactly as it was.
 *
 * Restore rule: any tree that is not `cleared`. Unlike plans, a finished design
 * tree is still worth showing (the user reviews what was built), and a restored
 * tree never drives a run by itself.
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { DesignTree } from '@waw/shared-types'
import { readJsonQuarantining, sessionKey, writeJsonAtomic } from '../session-file.js'
import { readDesignTree, writeDesignTree } from './store.js'

export interface DesignSnapshotFile {
  version: 1
  sessionId: string
  savedAt: string
  /** `null` records a cleared tree, so an older snapshot cannot win. */
  tree: DesignTree | null
}

export function designSnapshotDir(configDir: string): string {
  return join(configDir, 'design-snapshots')
}

export function designSnapshotFile(configDir: string, sessionId?: string): string {
  return join(designSnapshotDir(configDir), `${sessionKey(sessionId)}.json`)
}

export interface DesignSnapshotStore {
  save(tree: DesignTree | null, sessionId?: string): Promise<void>
  read(sessionId?: string): Promise<DesignTree | null>
  restorable(): Promise<Array<{ sessionId: string; tree: DesignTree }>>
}

export function createDesignSnapshotStore(configDir: string): DesignSnapshotStore {
  const dir = designSnapshotDir(configDir)
  const file = (sessionId?: string) => join(dir, `${sessionKey(sessionId)}.json`)

  return {
    async save(tree, sessionId) {
      const key = sessionKey(sessionId)
      const body: DesignSnapshotFile = {
        version: 1,
        sessionId: key,
        savedAt: new Date().toISOString(),
        tree,
      }
      await writeJsonAtomic(file(key), body)
    },
    async read(sessionId) {
      const body = await readJsonQuarantining<DesignSnapshotFile>(file(sessionId))
      return body?.tree ?? null
    },
    async restorable() {
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        return []
      }
      const rows: Array<{ sessionId: string; tree: DesignTree }> = []
      for (const name of names) {
        if (!name.endsWith('.json')) continue
        const body = await readJsonQuarantining<DesignSnapshotFile>(join(dir, name))
        if (!body?.tree || body.tree.status === 'cleared') continue
        rows.push({ sessionId: name.slice(0, -'.json'.length), tree: body.tree })
      }
      return rows
    },
  }
}

/**
 * Put back every snapshot tree this workspace root is missing. Disk wins: a tree
 * that exists here is current truth (it may be newer than the snapshot).
 */
export async function restoreDesignSnapshots(
  workspaceRoot: string,
  configDir: string,
): Promise<string[]> {
  const store = createDesignSnapshotStore(configDir)
  const restored: string[] = []
  for (const row of await store.restorable()) {
    const existing = await readDesignTree(workspaceRoot, row.sessionId)
    if (existing) continue
    await writeDesignTree(workspaceRoot, row.tree)
    restored.push(row.sessionId)
  }
  return restored
}

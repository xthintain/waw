/**
 * A session's design tree on disk: `<workspace>/.waw/design/<sessionId>.json`.
 *
 * One file per conversation, same layout rules as plans and goals. The tree is
 * tied to the session id (not the project directory) so two conversations —
 * even in the same project — never share nodes, and a reopened conversation
 * finds its own tree where it left it.
 */
import type { DesignTree } from '@waw/shared-types'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readJsonQuarantining, sessionFilePath, writeJsonAtomic } from '../session-file.js'

export function designTreeFilePath(workspaceRoot: string, id?: string): string {
  return sessionFilePath(workspaceRoot, 'design', id)
}

export async function readDesignTree(
  workspaceRoot: string,
  id?: string,
): Promise<DesignTree | null> {
  return readJsonQuarantining<DesignTree>(designTreeFilePath(workspaceRoot, id))
}

export async function writeDesignTree(workspaceRoot: string, tree: DesignTree): Promise<void> {
  tree.updatedAt = new Date().toISOString()
  await writeJsonAtomic(designTreeFilePath(workspaceRoot, tree.sessionId), tree)
}

/**
 * Every persisted tree, one per session, for the host's connect-time snapshot.
 *
 * Cleared trees are omitted: `cleared` means the work was ended, and a snapshot
 * must not resurrect it.
 */
export async function listDesignTrees(workspaceRoot: string): Promise<DesignTree[]> {
  const dir = join(workspaceRoot, '.waw', 'design')
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const trees: DesignTree[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const tree = await readJsonQuarantining<DesignTree>(join(dir, name))
    if (!tree || tree.status === 'cleared' || !Array.isArray(tree.nodes)) continue
    trees.push({
      ...tree,
      sessionId:
        typeof tree.sessionId === 'string' && tree.sessionId
          ? tree.sessionId
          : name.slice(0, -'.json'.length),
    })
  }
  return trees
}

/** `@` palette data — a curated workspace file index (no backend yet) + a fuzzy matcher. */

export interface FileEntry {
  path: string
  desc: string
}

/**
 * A small curated index standing in for the workspace scanner. Swap for the real one later.
 *
 * Every path is relative to the LAUNCH directory, which is also the agent's workspace
 * root (`workspaceRoot` in config), so the `@`-picked path is always one the tools can
 * open. Two entries used to point outside the TUI (`docs/tui.md`,
 * `packages/llm-compat/...`): readable only from the repo root, and from there the other
 * seven were not — a mixed base where no launch directory could resolve the whole list.
 */
export const fileIndex: FileEntry[] = [
  { path: 'src/agent/llm.ts', desc: 'LLM wiring' },
  { path: 'src/agent/tools/shell-exec.ts', desc: 'shell exec tool' },
  { path: 'src/ui-state/reducer.ts', desc: 'app state machine' },
  { path: 'src/feed/feed.ts', desc: 'stream feed' },
  { path: 'src/feed/mapper.ts', desc: 'agent event → UI state' },
  { path: 'src/isolated/layout-model.ts', desc: 'layout engine' },
  { path: 'src/core/module.ts', desc: 'module contract' },
  { path: 'src/shell/TopBar.tsx', desc: 'top framework' },
  { path: 'src/stream/Stream.tsx', desc: 'living stream' },
]

/** Case-insensitive subsequence match on the path; the query chars must appear in order. */
export function filterFiles(query: string): FileEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return fileIndex
  return fileIndex.filter((f) => {
    const path = f.path.toLowerCase()
    if (path.includes(q)) return true
    // subsequence match: every query char appears in order
    let i = 0
    for (const ch of path) if (ch === q[i]) i++
    return i >= q.length
  })
}

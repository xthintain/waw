/** `@` palette data — a curated workspace file index (no backend yet) + a fuzzy matcher. */

export interface FileEntry {
  path: string
  desc: string
}

/** A small curated index standing in for the workspace scanner. Swap for the real one later. */
export const fileIndex: FileEntry[] = [
  { path: 'src/agent/llm.ts', desc: 'LLM wiring' },
  { path: 'src/agent/tools/shell.ts', desc: 'pwsh shell tool' },
  { path: 'src/ui-state/reducer.ts', desc: 'app state machine' },
  { path: 'src/ui-state/feed.ts', desc: 'stream feed' },
  { path: 'src/isolated/layout-model.ts', desc: 'layout engine' },
  { path: 'src/shell/TopBar.tsx', desc: 'top framework' },
  { path: 'src/stream/Stream.tsx', desc: 'living stream' },
  { path: 'docs/tui.md', desc: 'TUI design' },
  { path: 'packages/llm-compat/src/wire/think-stream.ts', desc: 'stream mixer' },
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

// agent/agents-md.ts — walk up from a dir to the repo root, collecting AGENTS.md / CLAUDE.md.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export interface CollectedMd {
  path: string
  content: string
}

/** Collect AGENTS.md/CLAUDE.md from `fromDir` up to (and including) the git root. */
export function collectAgentsMd(fromDir: string): CollectedMd[] {
  const out: CollectedMd[] = []
  let dir = resolve(fromDir)
  for (;;) {
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const p = join(dir, name)
      if (existsSync(p)) out.push({ path: p, content: readFileSync(p, 'utf8') })
    }
    if (existsSync(join(dir, '.git'))) break
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return out
}

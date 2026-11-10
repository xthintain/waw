// agent/agents-md.ts — walk up from a dir to the repo root, collecting AGENTS.md / CLAUDE.md.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export interface CollectedMd {
  path: string
  content: string
  /**
   * Read from the user's machine-wide instructions because the project has
   * none. The distinction matters to the prompt: a global rule may be about a
   * different repository, so the project's own files always outrank it.
   */
  global?: boolean
}

/**
 * The user's own instruction files, used only when the project has neither.
 *
 * `~/AGENTS.md` is the cross-agent convention; `~/.claude/CLAUDE.md` is where
 * this machine's Claude Code rules live. Both are ordinary Markdown, so a
 * project that has not written any rules still gets the person's standing ones.
 */
export function globalAgentFiles(): string[] {
  return [join(homedir(), 'AGENTS.md'), join(homedir(), '.claude', 'CLAUDE.md')]
}

/**
 * Collect AGENTS.md/CLAUDE.md from `fromDir` up to (and including) the git root.
 *
 * When the walk finds nothing, the machine-wide files are appended: "read the
 * project's rules, else the global ones" is one rule, and splitting it across
 * the loader and the prompt would let the two halves disagree.
 */
export function collectAgentsMd(
  fromDir: string,
  globalFiles: readonly string[] = globalAgentFiles(),
): CollectedMd[] {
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
  if (out.length > 0) return out
  for (const p of globalFiles) {
    if (existsSync(p)) out.push({ path: p, content: readFileSync(p, 'utf8'), global: true })
  }
  return out
}

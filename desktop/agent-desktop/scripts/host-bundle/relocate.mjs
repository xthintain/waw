/**
 * Make a bundle relocatable: no symlink, no junction, no reparse point.
 *
 * pnpm's default linker writes absolute links on Windows, which break as soon
 * as the tree is installed under another path. The installer bundle is built
 * with `--node-linker=hoisted`, but `file:` dependencies and `.bin` shims can
 * still produce links, so this pass dereferences anything left and then asserts
 * the tree is clean. The move test in `smoke.mjs` proves the result can run from
 * a different directory.
 */
import {
  chmodSync,
  copyFileSync,
  cpSync,
  lstatSync,
  readdirSync,
  realpathSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'

/** Replace one link with a real copy of its target. */
function materialize(path) {
  const target = realpathSync(path)
  const targetStat = statSync(target)
  // `unlinkSync` removes the link itself; `rm -r` on a Windows junction would
  // recurse into the target and delete its contents.
  unlinkSync(path)
  if (targetStat.isDirectory()) {
    cpSync(target, path, { recursive: true, dereference: true })
  } else {
    copyFileSync(target, path)
    chmodSync(path, targetStat.mode)
  }
}

/** Dereference every link below `root`; returns how many were replaced. */
export function dereferenceTree(root) {
  let replaced = 0
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) {
        materialize(path)
        replaced += 1
        // The copied directory may itself contain links.
        if (lstatSync(path).isDirectory()) walk(path)
      } else if (stat.isDirectory()) {
        walk(path)
      }
    }
  }
  walk(root)
  return replaced
}

/** Every path below `root` that is still a link (diagnostic for failures). */
export function findLinks(root) {
  const links = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) {
        links.push(path)
      } else if (stat.isDirectory()) {
        walk(path)
      }
    }
  }
  walk(root)
  return links
}

export function assertNoLinks(root) {
  const links = findLinks(root)
  if (links.length > 0) {
    const sample = links.slice(0, 5).join('\n  ')
    throw new Error(`bundle still has ${links.length} link(s):\n  ${sample}`)
  }
}

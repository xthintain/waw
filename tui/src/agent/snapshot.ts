/**
 * Coalesce the kernel's block stream into the transcript that gets saved.
 *
 * The kernel's `blocks` array collects ONE entry per streamed delta, which is
 * right for the live stream — the reducer merges consecutive text into a single
 * growing paragraph as it draws, and the deltas are what make that possible. But
 * the same array is what `onTurnEnd` snapshots, so every session file recorded a
 * block per token: a 274-character answer was persisted as 56 blocks, bloating
 * every session and forcing a restore to re-merge what the save should have
 * done once.
 *
 * The merge rule mirrors the reducer's, deliberately — including the fence seam,
 * where two blocks must NOT be joined raw: a block ending on a ``` line followed
 * by one opening a fence would fuse into "``````ts", and the fence reader would
 * then see neither boundary.
 */
import type { StreamBlock } from '../ui-state/model.js'

/** A separator is owed only where joining raw would fuse two fence lines. */
function seam(prev: string, next: string): string {
  return prev.endsWith('```') && next.startsWith('```') ? '\n' : ''
}

/**
 * Merge consecutive same-kind stream deltas into one block. Everything else is
 * passed through in order, and a non-text block always breaks a run.
 */
export function coalesceBlocks(blocks: StreamBlock[]): StreamBlock[] {
  const out: StreamBlock[] = []
  for (const b of blocks) {
    const last = out[out.length - 1]
    if (b.kind === 'text' && last?.kind === 'text') {
      out[out.length - 1] = { ...last, text: last.text + seam(last.text, b.text) + b.text }
      continue
    }
    if (b.kind === 'thinking' && last?.kind === 'thinking') {
      // The settled span rides the LAST delta, so later values win.
      out[out.length - 1] = {
        kind: 'thinking',
        text: last.text + b.text,
        ...(b.ms !== undefined ? { ms: b.ms } : last.ms !== undefined ? { ms: last.ms } : {}),
      }
      continue
    }
    if (b.kind === 'tool' && (b.status === 'done' || b.status === 'err')) {
      let replaced = false
      if (b.callId) {
        for (let i = out.length - 1; i >= 0; i -= 1) {
          const prev = out[i]
          if (prev?.kind === 'tool' && prev.status === 'run' && prev.callId === b.callId) {
            out[i] = b
            replaced = true
            break
          }
        }
      }
      if (!replaced) {
        for (let i = out.length - 1; i >= 0; i -= 1) {
          const prev = out[i]
          if (prev?.kind === 'tool' && prev.name === b.name && prev.status === 'run') {
            out[i] = b
            replaced = true
            break
          }
        }
      }
      if (replaced) continue
    }
    out.push(b)
  }
  return out
}

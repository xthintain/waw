/**
 * The patch a tool call is about to apply, carried on its stream block.
 *
 * `cmd::apply_patch` receives the raw patch as an argument, but the desktop
 * only ever saw the 120-character `note` and the tool's output ("updated x"),
 * so its code-changes pane had nothing to draw and showed a fixture instead.
 * Attaching the patch here gives that pane the real thing.
 *
 * The cap is deliberately small. Session transcripts are rewritten whole on
 * every checkpoint, and one 2 MiB patch would double a large session file on
 * each write; 64 KiB is enough to show a meaningful diff and bounded.
 */
import { sanitizeApplyPatchArgs } from './tools/apply-patch-text.js'

export const MAX_BLOCK_DIFF_BYTES = 64 * 1024

const PATCH_TOOLS = new Set(['cmd::apply_patch', 'fs::apply_patch'])

/**
 * `diff` / `diffTruncated` for a tool block, or `{}` when the call carries no
 * patch. Only the apply-patch family qualifies: `fs::write_file` never sends
 * the old side, so a diff there would be a guess, not a diff.
 */
export function patchDiffOf(
  tool: string,
  args: unknown,
): { diff?: string; diffTruncated?: boolean } {
  if (!PATCH_TOOLS.has(tool)) return {}
  const normalized = sanitizeApplyPatchArgs(args)
  if (!normalized || typeof normalized !== 'object' || Array.isArray(normalized)) return {}
  const patch = (normalized as Record<string, unknown>).patch
  if (typeof patch !== 'string') return {}
  // Strip a byte-order mark by code point: writing it literally would put an
  // invisible character in this source file.
  const text = (patch.charCodeAt(0) === 0xfeff ? patch.slice(1) : patch).replace(/\r\n/g, '\n')
  if (!text.trim()) return {}

  if (Buffer.byteLength(text, 'utf8') <= MAX_BLOCK_DIFF_BYTES) return { diff: text }
  return { diff: truncateUtf8(text, MAX_BLOCK_DIFF_BYTES), diffTruncated: true }
}

/** Cut at a UTF-8 boundary, then back to the last newline so no hunk is half a character. */
function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8')
  let end = Math.min(maxBytes, buf.length)
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1
  const slice = buf.subarray(0, end).toString('utf8')
  const nl = slice.lastIndexOf('\n')
  return nl >= 0 ? slice.slice(0, nl + 1) : slice
}

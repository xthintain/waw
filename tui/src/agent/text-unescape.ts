// agent/text-unescape.ts — restore newlines a model escaped inside a string argument.
/**
 * Models sometimes write a tool argument whose newlines are already escaped:
 * `请确认：\n\n1. …` arrives as the two characters `\` + `n` rather than a real
 * line break. The JSON itself is faithful (nothing in the pipeline double-parses
 * it), but a string built for a human then reads as one endless line — the HITL
 * dialog showed the escapes verbatim.
 *
 * Only strings WITHOUT a real newline are rewritten. Text that shows `\n` on
 * purpose (a code sample, a grep pattern) almost always carries real newlines
 * around it, and leaving that alone is the safe default.
 *
 * A Windows path is the other case where `\n` is data, not an escape:
 * `C:\node_modules` has no real newline and would have been split into two
 * lines in the middle of the filename. One `X:\` anywhere is enough to keep the
 * string verbatim.
 */
export function readableModelText(text: string): string {
  if (!text || text.includes('\n') || text.includes('\r')) return text
  if (!/\\[nrt]/.test(text)) return text
  if (/[A-Za-z]:\\/.test(text)) return text
  return text.replace(/\\r\\n|\\[nrt]/g, (match) => (match === '\\t' ? '\t' : '\n'))
}

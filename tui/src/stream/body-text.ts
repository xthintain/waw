// body-text.ts — the ONE place a block's text becomes what the viewport shows.
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown.js'

/**
 * The string the viewport DRAWS and MEASURES for a block.
 *
 * WHY THIS EXISTS, and it is a bug story rather than a tidy-up. `normalizeAssistantMarkdown`
 * is a WHOLE-DOCUMENT transform: `fixInlineMarkdownLayout` merges and splits lines against
 * each other and the result is `trimEnd()`-ed. It used to run as an `itemToBlock` chain
 * stage, where the items are DELTAS — so every fragment was normalized as if it were the
 * whole answer, and the rules ate the newlines that sat ON the fragment boundaries:
 *
 *   "\n- 第一"        → "- 第一"      (leading blank gone)
 *   "项内容\n"        → "项内容"      (trailing newline gone)
 *   "- 第二项内容\n\n" → "- 第二项内容"
 *
 * Measured on a real endpoint: the raw concatenation had 10 lines, the per-delta
 * normalization 4, and whole-text normalization 10 — identical to raw. So the transform is
 * not the problem; applying it to a fragment was. A delta is not a document and must never
 * be treated as one.
 *
 * WHY A MUTABLE MODULE VALUE rather than a prop. Same reason as `leading.ts`: the row budget
 * (`blockLineRows`) and the renderer (`case 'text'`) are two pure functions that must call
 * it with the SAME argument, and threading a function through both would make that agreement
 * depend on two call sites passing it identically. One value, set once, read by both.
 *
 * The switch is not decided here. `setBodyNormalizer` is handed the markdown CONNECTOR's
 * `normalize`, which already answers "live?" per call from the module registry — so there is
 * one truth about whether markdown is on, and turning the module off makes this the identity
 * without a restart. The default below is the same rule the connectors use: an absent
 * declaration is not a decision, so a session with no module system still normalizes.
 */
let normalizer: (text: string) => string = normalizeAssistantMarkdown

/** Install the gate. Called with the markdown connector's `normalize`. */
export function setBodyNormalizer(fn: (text: string) => string): void {
  normalizer = fn
}

/** The current gate, for a test that must not leak one into the next. */
export function bodyNormalizer(): (text: string) => string {
  return normalizer
}

/**
 * A block's raw text, normalized exactly once — here, at whole-block granularity.
 *
 * Both consumers call this and only this: `annotate()` never has to know, and the two cannot
 * disagree about the string any more than they can about the width.
 */
export function bodyText(raw: string): string {
  return normalizer(raw)
}

/** Undo `setBodyNormalizer`. Tests and a teardown that must not leave a global behind. */
export function resetBodyNormalizer(): void {
  normalizer = normalizeAssistantMarkdown
}

/**
 * The names of the reply layouts, and which one is the default.
 *
 * This file holds only the SETTING vocabulary (ids, labels, validation). The
 * prompt prose lives in `agent/output-styles.ts`: config is read before the
 * agent exists, so keeping the prose here would make the low layer depend on
 * prompt text for a field it only needs to validate.
 */

export type OutputStyleId = 'concise' | 'professional' | 'cute'

export const OUTPUT_STYLE_IDS: readonly OutputStyleId[] = ['concise', 'professional', 'cute']

export const DEFAULT_OUTPUT_STYLE: OutputStyleId = 'concise'

export function isOutputStyle(value: unknown): value is OutputStyleId {
  return typeof value === 'string' && (OUTPUT_STYLE_IDS as readonly string[]).includes(value)
}

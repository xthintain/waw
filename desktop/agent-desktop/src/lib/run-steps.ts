/**
 * One line per thing a run is doing, for the status strip above the composer.
 *
 * Derived from the wire rather than from a mounted component: the trail used to
 * be pushed by `RunStatus`'s effect, so a conversation that ran while another
 * one was on screen collected no steps at all — switching to it later showed a
 * clock and an outcome over an empty strip, and once another chat's run took
 * the single terminal slot the bar disappeared entirely.
 */
import { toolLabel } from '../fixtures'

/** Body / prose phases — never shown in the status trail. */
export function isBodyPhase(phase: string | null | undefined): boolean {
  if (!phase) return true
  return /回复|正文|输出中|writing|stream/i.test(phase)
}

/** The trail's stable word for a thinking beat; the strip dresses it up. */
export const THINKING_STEP_LABEL = '思考中'

export function stepFromPhase(phase: string): string | null {
  if (isBodyPhase(phase)) return null
  if (/思考|think/i.test(phase)) return THINKING_STEP_LABEL
  if (/等待确认|hitl/i.test(phase)) return '等待确认'
  if (/生成中|^run$/i.test(phase)) return null
  if (/^工具\s*·|^完成\s*·|^失败\s*·/.test(phase)) return null
  return phase
}

/**
 * A tool step: what the call was for, else the tool's own label.
 *
 * `description` is the model's intent for this call (the tool card's subtitle);
 * a call without one falls back to the registered Chinese label, so the strip
 * never shows a bare namespaced id where a human word exists.
 */
export function stepFromTool(name: string, description?: string): string {
  const desc = description?.trim()
  if (desc && desc !== name) return desc
  return toolLabel(name)
}

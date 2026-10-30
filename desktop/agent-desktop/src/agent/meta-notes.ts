/**
 * Switch notes are bookkeeping the pickers already show.
 *
 * The TUI host emits `llm → model (…), provider (…)（下一轮生效）` on a model
 * switch and `reasoning → low` on an effort switch. The desktop appends host
 * meta notes into the assistant bubble, so each switch used to leave a
 * `（提示）` line in the conversation — repeatedly, once per switch. The picker
 * reflects the active target, so the transcript skips these notes (live feed
 * and replay) and keeps everything else: errors, degraded modules, plugins.
 */
const SWITCH_NOTE = /^(?:llm|reasoning)\s*→\s/

export function isSwitchNote(text: string): boolean {
  return SWITCH_NOTE.test(text.trim())
}

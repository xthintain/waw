/**
 * `llm → model (…), provider (…), …（下一轮生效）` is emitted by the TUI host on
 * every model/config switch. The desktop appends host meta notes into the
 * assistant bubble, so a switch showed up as a `（提示）` line inside the
 * conversation — repeatedly, once per switch. The picker already reflects the
 * active target, so the transcript skips these notes (live feed and replay).
 */
export function isLlmSwitchNote(text: string): boolean {
  return text.startsWith('llm → ')
}

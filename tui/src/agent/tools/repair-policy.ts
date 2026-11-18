/**
 * Which tools may have a truncated argument payload CLOSED rather than dropped.
 *
 * The upstream failure this exists for (DeepSeek-V4.1-Flash via a relay, see
 * `packages/llm-compat/src/wire/truncated-args.ts`) ends a tool call inside a
 * JSON string while still reporting `tool_use`. The prefix is unambiguous, so
 * closing it is deterministic — but only safe for tools that merely RECORD
 * something.
 *
 * THE LIST IS AN ALLOWLIST ON PURPOSE. `shell::exec` with a half-written command
 * (`{"command": "rm -rf /home/us`) would become a complete, executable request
 * the model never finished writing; the same goes for `fs::write_file`,
 * `http::*` and anything remote. Those stay on the drop-and-retry path no matter
 * how clean the prefix looks. Add a tool here only after asking "if the model
 * was cut mid-sentence, is executing the prefix harmless and obviously what it
 * meant?" — for plan metadata the answer is yes; for side effects it is not.
 */
const REPAIRABLE = new Set([
  // Plan metadata: local state, edited through the plan UI, no external effect.
  'cmd::plan::create',
  'cmd::plan::add_todo',
  'cmd::plan::update_todo',
  'cmd::plan::delete_todo',
  'cmd::plan::update',
  'cmd::plan::clear',
])

/** Predicate handed to the wire's truncation repair (decoded tool name). */
export function repairableTruncatedToolArgs(toolName: string): boolean {
  return REPAIRABLE.has(toolName)
}

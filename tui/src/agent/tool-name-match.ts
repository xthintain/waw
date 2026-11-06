/**
 * Matching a name the MODEL wrote to a name this program actually registered.
 *
 * The wire already rewrites `cmd::plan::update_todo` to `cmd-plan-update_todo`
 * (Anthropic / Responses only accept `[a-zA-Z0-9_-]`), and the reply is decoded
 * back through the same table. That works while the model echoes the wire name
 * exactly — and it does not always: in one real session the same call arrived as
 * `cmd::plan::update_todo`, `cmd-plan-update_todo`, and `cmd-plan-update_todo`
 * again after the table had been rebuilt, and the last two fell through to the
 * plugin hub, which answered "external tool not loaded: … call tool::load first".
 * The model believed it, retried the same wrong spelling, burned its rounds, and
 * the conversation stopped mid-task looking like a stall.
 *
 * So a name is resolved the way a person would read it: separators are noise.
 * `_`, `-`, `:`, `.` and `/` all mean the same boundary here. This is a LOOKUP
 * FALLBACK, not a rewrite: the exact name always wins, and a loose form that
 * matches two different tools resolves to nothing rather than guessing.
 */
import { looseToolName } from '@waw/llm-compat'

/** The registered name a written name most likely means, or undefined. */
export function resolveToolName<T>(
  written: string,
  names: Iterable<string>,
  lookup: (name: string) => T | undefined,
): { name: string; tool: T; exact: boolean } | undefined {
  const exact = lookup(written)
  if (exact) return { name: written, tool: exact, exact: true }
  const wanted = looseToolName(written)
  if (!wanted) return undefined
  let match: string | undefined
  for (const name of names) {
    if (looseToolName(name) !== wanted) continue
    // Two registered tools that collapse to the same loose form: refuse, because
    // a wrong guess would run someone else's tool.
    if (match !== undefined && match !== name) return undefined
    match = name
  }
  if (match === undefined) return undefined
  const tool = lookup(match)
  return tool ? { name: match, tool, exact: false } : undefined
}

/**
 * The refusal a model gets for a name nothing answers to.
 *
 * Naming a few candidates matters more than being terse: the model's failure
 * mode here is retrying the SAME wrong spelling, so the message has to hand it
 * a name that will work. Substring both ways, because `cmd-plan-update_todo`
 * vs `cmd::plan::update_todo` shares no common prefix once separators differ.
 */
export function nearToolNames(written: string, names: Iterable<string>, limit = 4): string[] {
  const wanted = looseToolName(written)
  if (!wanted) return []
  const scored: Array<{ name: string; score: number }> = []
  for (const name of names) {
    const loose = looseToolName(name)
    if (!loose) continue
    let score = 0
    if (loose.includes(wanted) || wanted.includes(loose)) score = 3
    else {
      // Longest shared prefix/suffix in loose form, as a cheap similarity.
      let head = 0
      while (head < loose.length && head < wanted.length && loose[head] === wanted[head]) head++
      let tail = 0
      while (
        tail < loose.length - head &&
        tail < wanted.length - head &&
        loose[loose.length - 1 - tail] === wanted[wanted.length - 1 - tail]
      ) {
        tail++
      }
      score = head + tail >= 8 ? 2 : 0
    }
    if (score > 0) scored.push({ name, score })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((row) => row.name)
}

export function unknownToolText(written: string, names: Iterable<string>): string {
  const near = nearToolNames(written, names)
  if (near.length === 0) return `tool not registered: ${written}`
  return `tool not registered: ${written} — 已注册的相近工具：${near.join(' / ')}（工具名必须与 tools[] 完全一致，分隔符不能换写）`
}

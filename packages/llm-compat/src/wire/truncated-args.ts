/**
 * Closing a tool-call argument object the provider stopped writing mid-string.
 *
 * WHY. A wire normally hands us either valid JSON or a plainly cut stream. Some
 * upstreams do a third thing: the model finishes its prose INSIDE a string
 * argument and ends the call there, while still reporting a normal
 * `tool_calls` / `tool_use` finish reason. Replaying one such request against
 * the same provider reproduces it byte for byte (see the `/tmp/waw-sse-debug`
 * capture in the bug report), so it is generation, not transport.
 *
 * WHAT THIS IS NOT. It is not a general "fix up the model's JSON" utility. The
 * ONLY shape accepted is the one that is unambiguous: the text stops while a
 * STRING VALUE is still open, at brace depth >= 1, with no dangling escape.
 * Closing that string and the open containers is a deterministic completion —
 * nothing is invented. A call cut after a colon, a comma, or between keys could
 * mean several different objects, and is refused (`null`).
 *
 * WHO MAY USE IT. The caller decides, per tool: opening a truncated argument is
 * fine for local metadata (a plan TODO's status) and unacceptable for anything
 * with side effects — a half-written `rm -rf /home/us` would become a complete
 * command. The wire takes a predicate; the agent passes an explicit allowlist.
 */

/**
 * Close an argument payload that stopped inside a string value.
 *
 * Returns the completed JSON text, or `null` when the prefix is not the
 * unambiguous shape described above (or still does not parse after closing).
 */
export function closeTruncatedJson(text: string): string | null {
  const raw = text.trim()
  if (!raw) return null

  let inString = false
  let escaped = false
  const stack: string[] = []
  for (const ch of raw) {
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{' || ch === '[') stack.push(ch)
    else if (ch === '}' || ch === ']') stack.pop()
  }

  // The one shape we repair: a value string still open, containers open, and no
  // half-written escape (`\` or `\u12`) that closing would corrupt.
  if (!inString || escaped || stack.length === 0) return null
  if (/\\u[0-9a-fA-F]{0,3}$/.test(raw)) return null

  let closed = `${raw}"`
  for (let i = stack.length - 1; i >= 0; i--) closed += stack[i] === '{' ? '}' : ']'

  try {
    const parsed = JSON.parse(closed) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    return closed
  } catch {
    return null
  }
}

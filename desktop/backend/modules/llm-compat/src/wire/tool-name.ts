/**
 * OpenAI Responses / Anthropic 函数名：`^[a-zA-Z0-9_-]+$`。
 * 不写死 `::`：凡 pattern 外字符一律压成 `-`（与既有 Anthropic `::`→`-` 同形），
 * 再靠本轮 canonical↔wire 表回解。新增工具只要走这张表就不会再 400。
 */
export const WIRE_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/

const ILLEGAL_RUN = /[^a-zA-Z0-9_-]+/g

export interface WireToolNameMap {
  encode(canonical: string): string
  decode(wire: string): string
}

export function isWireSafeToolName(name: string): boolean {
  return name.length > 0 && WIRE_TOOL_NAME_PATTERN.test(name)
}

/** 连续非法字符压成单个 `-`，去掉首尾 `-`。碰撞处理在 map 里做。 */
export function sanitizeWireToolName(name: string): string {
  const s = name.replace(ILLEGAL_RUN, '-').replace(/^-+|-+$/g, '')
  return s || 'tool'
}

export function collectCanonicalToolNames(
  tools?: Array<{ function: { name: string } }>,
  messages?: Array<{
    role: string
    tool_calls?: Array<{ function: { name: string } }>
  }>,
): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  const add = (n: string): void => {
    if (!n || seen.has(n)) return
    seen.add(n)
    names.push(n)
  }
  for (const t of tools ?? []) add(t.function.name)
  for (const m of messages ?? []) {
    if (m.role !== 'assistant') continue
    for (const tc of m.tool_calls ?? []) add(tc.function.name)
  }
  return names
}

export function createWireToolNameMap(canonicalNames: Iterable<string>): WireToolNameMap {
  const toWire = new Map<string, string>()
  const toCanonical = new Map<string, string>()
  const used = new Set<string>()

  const claim = (canonical: string, preferred: string): string => {
    let wire = preferred
    if (used.has(wire) && toCanonical.get(wire) !== canonical) {
      let i = 2
      while (used.has(`${preferred}_${i}`)) i++
      wire = `${preferred}_${i}`
    }
    used.add(wire)
    toWire.set(canonical, wire)
    toCanonical.set(wire, canonical)
    return wire
  }

  const pending: string[] = []
  for (const name of canonicalNames) {
    if (!name || toWire.has(name)) continue
    if (isWireSafeToolName(name)) claim(name, name)
    else pending.push(name)
  }
  for (const name of pending) {
    claim(name, sanitizeWireToolName(name))
  }

  const encode = (canonical: string): string => {
    const hit = toWire.get(canonical)
    if (hit) return hit
    const preferred = isWireSafeToolName(canonical) ? canonical : sanitizeWireToolName(canonical)
    return claim(canonical, preferred)
  }

  const decode = (wire: string): string => toCanonical.get(wire) ?? wire

  return { encode, decode }
}

export function wireToolNameMapFromContext(
  tools?: Array<{ function: { name: string } }>,
  messages?: Array<{
    role: string
    tool_calls?: Array<{ function: { name: string } }>
  }>,
): WireToolNameMap {
  return createWireToolNameMap(collectCanonicalToolNames(tools, messages))
}

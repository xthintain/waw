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

/**
 * 把 `_` / `-` / `:` / `.` 等一律当作同一类分隔符后的形态。
 *
 * 模型并不总能原样复述 `tools[]` 里的名字：同一条调用，同一次会话里出现过
 * `cmd-plan-update_todo`、`cmd-plan-update-todo`、`cmd::plan::update_todo` 三种写法。
 * 只靠「本轮回传的那一个 wire 名」精确匹配，第三种写法会被当成外部工具，
 * 回一句 "external tool not loaded" —— 模型据此以为要先 `tool::load`，
 * 于是反复重试同一个错名字，直到轮数耗尽、对话看起来「半截停了」。
 */
export function looseToolName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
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
  /** `looseToolName` → canonical，只在该形态唯一时填入（歧义就不猜）。 */
  const loose = new Map<string, string>()
  const looseAmbiguous = new Set<string>()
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
    const key = looseToolName(canonical)
    const prev = loose.get(key)
    if (prev !== undefined && prev !== canonical) looseAmbiguous.add(key)
    else loose.set(key, canonical)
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

  const decode = (wire: string): string => {
    const exact = toCanonical.get(wire)
    if (exact) return exact
    // 模型换了一种分隔符写同一个工具名时，按分隔符无关的形态回解。
    const key = looseToolName(wire)
    if (looseAmbiguous.has(key)) return wire
    return loose.get(key) ?? wire
  }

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

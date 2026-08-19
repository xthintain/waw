// DeepSeek DSML（V3.2/V4 工具调用标记语言）解析与编码。
// 参考：deepseek-ai encoding README / vLLM deepseek_v4_encoding。
import type { LlmMessage, LlmStreamItem } from '../types'

const DSML_TOKEN = '｜DSML｜'

/** 归一化各类 DSML 标记变体为单杠全角 `｜DSML｜` */
export function normalizeDsmlMarkup(text: string): string {
  // 全角｜ (U+FF5C) 或 ASCII |，单/双杠；允许杠两侧空白（部分解码/复制会插入空格）
  const bar = '\\s*[|｜]{1,2}\\s*'
  let s = text
    .replace(new RegExp(`(</?)${bar}DSML${bar}`, 'gi'), `$1${DSML_TOKEN}`)
    .replace(new RegExp(`(</?)DSML${bar}`, 'gi'), `$1${DSML_TOKEN}`)
  // `<｜DSML｜foo >` / `</｜DSML｜foo >` → 去掉 `>` 前多余空白
  s = s.replace(new RegExp(`(</?${escapeRegExp(DSML_TOKEN)}[^>]*?)\\s+>`, 'gi'), '$1>')
  return s
}

function openTag(name: string): string {
  return `<${DSML_TOKEN}${name}`
}

function closeTag(name: string): string {
  return `</${DSML_TOKEN}${name}>`
}

export interface DsmlParsedToolCall {
  name: string
  args: Record<string, unknown>
  callId: string
}

export function extractDsmlFromAssistantText(text: string): {
  cleanText: string
  toolCalls: DsmlParsedToolCall[]
} {
  if (!text) return { cleanText: '', toolCalls: [] }
  const normalized = normalizeDsmlMarkup(text)
  const toolCalls: DsmlParsedToolCall[] = []
  let callIndex = 0

  const wrappers = ['tool_calls', 'function_calls'] as const
  let clean = normalized
  for (const wrap of wrappers) {
    const re = new RegExp(
      `${escapeRegExp(openTag(wrap))}\\s*>\\s*([\\s\\S]*?)\\s*${escapeRegExp(closeTag(wrap))}`,
      'gi',
    )
    clean = clean.replace(re, (_full, body: string) => {
      for (const inv of parseInvokes(body)) {
        toolCalls.push({
          ...inv,
          callId: `dsml_${callIndex++}_${inv.name}`,
        })
      }
      return ''
    })
  }

  // 裸 invoke（无 tool_calls 外壳）也收成调用
  const bareInvokeRe = new RegExp(
    `${escapeRegExp(openTag('invoke'))}\\s+name="([^"]+)"\\s*>\\s*([\\s\\S]*?)\\s*${escapeRegExp(closeTag('invoke'))}`,
    'gi',
  )
  clean = clean.replace(bareInvokeRe, (_full, name: string, inner: string) => {
    if (name) {
      toolCalls.push({
        name,
        args: parseParameters(inner),
        callId: `dsml_${callIndex++}_${name}`,
      })
    }
    return ''
  })

  clean = stripResidualDsmlTags(clean)
  return { cleanText: clean.replace(/\n{3,}/g, '\n\n').trimEnd(), toolCalls }
}

/** 去掉完整块之后仍残留的开/闭标签与半截 DSML */
export function stripResidualDsmlTags(text: string): string {
  if (!text) return ''
  let s = normalizeDsmlMarkup(text)
  // 任意 <｜DSML｜...> 或 </｜DSML｜...>
  s = s.replace(new RegExp(`</?${escapeRegExp(DSML_TOKEN)}[^\\n>]*>`, 'gi'), '')
  // 行末未闭合半截
  s = s.replace(new RegExp(`</?${escapeRegExp(DSML_TOKEN)}[^\\n>]*$`, 'gi'), '')
  // 兼容未归一化 / 带空格的 ASCII·全角变体
  s = s.replace(/<\/?\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}[^\n>]*>/gi, '')
  s = s.replace(/<\/?\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}[^\n>]*$/gi, '')
  // 历史污染常见：解析半截后留下的裸 parameter/invoke（无 DSML 前缀）
  s = s.replace(/<\/?(?:parameter|invoke)\b[^>\n]*>/gi, '')
  s = s.replace(/<\/?(?:parameter|invoke)\b[^>\n]*$/gi, '')
  return s
}

/**
 * 仅清洗正文中的 DSML / 孤儿标签，不产出 tool_calls。
 * 用于历史回喂与 UI 落盘：完整块也只丢弃，避免把旧 invoke 重新当成本轮工具执行。
 */
export function scrubDsmlArtifacts(text: string): string {
  if (!text) return ''
  const { cleanText } = extractDsmlFromAssistantText(text)
  return cleanText
}

/** 清洗 LLM 回喂消息中的 DSML 残渣（保留已有 tool_calls，不从正文再解析出调用） */
export function scrubDsmlInLlmMessages(messages: LlmMessage[]): {
  messages: LlmMessage[]
  changed: boolean
} {
  let changed = false
  const out = messages.map((m) => {
    if (m.role !== 'assistant' || typeof m.content !== 'string' || !m.content) return m
    const scrubbed = scrubDsmlArtifacts(m.content)
    if (scrubbed === m.content) return m
    changed = true
    return { ...m, content: scrubbed }
  })
  return { messages: out, changed }
}

function parseInvokes(body: string): Array<{ name: string; args: Record<string, unknown> }> {
  const out: Array<{ name: string; args: Record<string, unknown> }> = []
  const invRe = new RegExp(
    `${escapeRegExp(openTag('invoke'))}\\s+name="([^"]+)"\\s*>\\s*([\\s\\S]*?)\\s*${escapeRegExp(closeTag('invoke'))}`,
    'gi',
  )
  for (const m of body.matchAll(invRe)) {
    const name = m[1] ?? ''
    const inner = m[2] ?? ''
    if (!name) continue
    out.push({ name, args: parseParameters(inner) })
  }
  return out
}

function parseParameters(inner: string): Record<string, unknown> {
  const args: Record<string, unknown> = {}
  const paramRe = new RegExp(
    `${escapeRegExp(openTag('parameter'))}\\s+name="([^"]+)"(?:\\s+string="(true|false)")?\\s*>` +
      `([\\s\\S]*?)${escapeRegExp(closeTag('parameter'))}`,
    'gi',
  )
  for (const m of inner.matchAll(paramRe)) {
    const key = m[1]
    if (!key) continue
    const isString = (m[2] ?? 'true') === 'true'
    const raw = (m[3] ?? '').trim()
    if (isString) {
      args[key] = raw
    } else {
      try {
        args[key] = JSON.parse(raw) as unknown
      } catch {
        args[key] = raw
      }
    }
  }
  // 兜底：整段 JSON 对象
  if (Object.keys(args).length === 0) {
    const trimmed = inner.trim()
    if (trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed) as Record<string, unknown>
        return obj
      } catch {
        /* ignore */
      }
    }
  }
  return args
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 流式剥离 DSML：未闭合标签先缓冲，闭合后产出 tool_call */
export class DsmlTextExtractor {
  private buf = ''
  private callIndex = 0

  push(chunk: string): LlmStreamItem[] {
    if (!chunk) return []
    this.buf += chunk
    return this.drain(false)
  }

  finish(): LlmStreamItem[] {
    return this.drain(true)
  }

  private drain(flush: boolean): LlmStreamItem[] {
    const items: LlmStreamItem[] = []
    const normalized = normalizeDsmlMarkup(this.buf)
    this.buf = normalized

    for (;;) {
      const start = findDsmlBlockStart(this.buf)
      if (start < 0) {
        if (flush) {
          const leftover = stripResidualDsmlTags(this.buf)
          if (leftover) items.push({ type: 'text', text: leftover })
          this.buf = ''
        } else {
          const hold = holdBackPartialTag(this.buf)
          const emit = stripResidualDsmlTags(this.buf.slice(0, this.buf.length - hold))
          if (emit) items.push({ type: 'text', text: emit })
          this.buf = this.buf.slice(this.buf.length - hold)
        }
        break
      }

      if (start > 0) {
        const prefix = stripResidualDsmlTags(this.buf.slice(0, start))
        if (prefix) items.push({ type: 'text', text: prefix })
        this.buf = this.buf.slice(start)
      }

      const end = findDsmlBlockEnd(this.buf)
      if (end < 0) {
        if (flush) {
          // 残缺块：剥掉 DSML 标签，避免原文泄漏到气泡
          const leftover = stripResidualDsmlTags(this.buf)
          if (leftover) items.push({ type: 'text', text: leftover })
          this.buf = ''
        }
        break
      }

      const block = this.buf.slice(0, end)
      this.buf = this.buf.slice(end)
      const parsed = extractDsmlFromAssistantText(block)
      if (parsed.cleanText) items.push({ type: 'text', text: parsed.cleanText })
      for (const tc of parsed.toolCalls) {
        items.push({
          type: 'tool_call',
          tool: tc.name,
          args: tc.args,
          callId: `dsml_${this.callIndex++}_${tc.name}`,
        })
      }
    }

    return items
  }
}

function findDsmlBlockStart(s: string): number {
  const a = s.search(new RegExp(escapeRegExp(openTag('tool_calls')) + '\\s*>'))
  const b = s.search(new RegExp(escapeRegExp(openTag('function_calls')) + '\\s*>'))
  const c = s.search(new RegExp(escapeRegExp(openTag('invoke')) + '\\s+name="'))
  const idxs = [a, b, c].filter((i) => i >= 0)
  return idxs.length ? Math.min(...idxs) : -1
}

function findDsmlBlockEnd(s: string): number {
  const closeA = closeTag('tool_calls')
  const closeB = closeTag('function_calls')
  const closeInv = closeTag('invoke')
  // 若以 invoke 开头（无 wrapper），闭合到该 invoke
  if (s.startsWith(openTag('invoke'))) {
    const i = s.indexOf(closeInv)
    return i < 0 ? -1 : i + closeInv.length
  }
  const iA = s.indexOf(closeA)
  const iB = s.indexOf(closeB)
  if (iA < 0 && iB < 0) return -1
  if (iA < 0) return iB + closeB.length
  if (iB < 0) return iA + closeA.length
  const i = Math.min(iA, iB)
  const close = i === iA ? closeA : closeB
  return i + close.length
}

function holdBackPartialTag(s: string): number {
  const lt = s.lastIndexOf('<')
  if (lt < 0) return 0
  const tail = s.slice(lt)
  if (tail.includes('>')) return 0
  // 可能是未写完的 DSML / 普通开标签前缀（含全角｜）
  if (
    tail === '<' ||
    /^<\/?[|｜]{0,2}D?S?M?L?[|｜]{0,2}[a-z_]*$/i.test(tail) ||
    /^<\/?[|｜]/.test(tail)
  ) {
    return s.length - lt
  }
  return 0
}

type OpenAiChatMsg = {
  role: string
  content?: string
  tool_calls?: Array<{
    id: string
    type?: string
    function: { name: string; arguments: string }
  }>
  tool_call_id?: string
}

/** 将 OpenAI 多轮消息改成 DSML 友好形态（无 role:tool；assistant 调用写入正文） */
export function encodeMessagesForDsmlCompat(messages: LlmMessage[]): OpenAiChatMsg[] {
  const out: OpenAiChatMsg[] = []
  let pendingTools: Array<{ tool_call_id: string; content: string }> = []

  const flushTools = () => {
    if (!pendingTools.length) return
    const content = pendingTools.map((t) => `<tool_result>${t.content}</tool_result>`).join('\n')
    out.push({ role: 'user', content })
    pendingTools = []
  }

  for (const m of messages) {
    if (m.role === 'tool') {
      pendingTools.push({ tool_call_id: m.tool_call_id, content: m.content })
      continue
    }
    flushTools()
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content })
      continue
    }
    if (m.role === 'assistant') {
      let content = m.content ?? ''
      if (m.tool_calls?.length) {
        const dsml = encodeToolCallsToDsml(
          m.tool_calls.map((tc) => ({
            name: tc.function.name,
            arguments: tc.function.arguments,
          })),
        )
        content = content ? `${content}\n\n${dsml}` : dsml
      }
      out.push({ role: 'assistant', content })
    }
  }
  flushTools()
  return out
}

export function encodeToolCallsToDsml(
  toolCalls: Array<{ name: string; arguments: string | Record<string, unknown> }>,
): string {
  const invokes = toolCalls.map((tc) => {
    const params = encodeArgumentsToDsml(tc)
    return `<${DSML_TOKEN}invoke name="${tc.name}">\n${params}\n</${DSML_TOKEN}invoke>`
  })
  return `<${DSML_TOKEN}tool_calls>\n${invokes.join('\n')}\n</${DSML_TOKEN}tool_calls>`
}

function encodeArgumentsToDsml(toolCall: {
  name: string
  arguments: string | Record<string, unknown>
}): string {
  let args: Record<string, unknown>
  if (typeof toolCall.arguments === 'string') {
    try {
      args = JSON.parse(toolCall.arguments) as Record<string, unknown>
    } catch {
      return `<${DSML_TOKEN}parameter name="_raw" string="true">${toolCall.arguments}</${DSML_TOKEN}parameter>`
    }
  } else {
    args = toolCall.arguments
  }
  return Object.entries(args)
    .map(([key, value]) => {
      const isStr = typeof value === 'string'
      const rendered = isStr ? value : JSON.stringify(value)
      return `<${DSML_TOKEN}parameter name="${key}" string="${isStr ? 'true' : 'false'}">${rendered}</${DSML_TOKEN}parameter>`
    })
    .join('\n')
}

export { DSML_TOKEN }

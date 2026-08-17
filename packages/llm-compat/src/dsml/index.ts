// DeepSeek DSML（V3.2/V4 工具调用标记语言）解析与编码。
// 参考：deepseek-ai encoding README / vLLM deepseek_v4_encoding。
import type { LlmMessage, LlmOpenAiTool, LlmStreamItem } from '../types'

const DSML_TOKEN = '｜DSML｜'

/** 归一化各类 DSML 标记变体为单杠全角 `｜DSML｜` */
export function normalizeDsmlMarkup(text: string): string {
  // 全角｜ (U+FF5C) 或 ASCII |，单/双杠
  const bar = '[|｜]{1,2}'
  return text
    .replace(new RegExp(`(</?)${bar}DSML${bar}`, 'gi'), `$1${DSML_TOKEN}`)
    .replace(new RegExp(`(</?)DSML${bar}`, 'gi'), `$1${DSML_TOKEN}`)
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
      `${escapeRegExp(openTag(wrap))}>\\s*([\\s\\S]*?)\\s*${escapeRegExp(closeTag(wrap))}`,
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

  return { cleanText: clean.replace(/\n{3,}/g, '\n\n').trimEnd(), toolCalls }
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
          if (this.buf) items.push({ type: 'text', text: this.buf })
          this.buf = ''
        } else {
          const hold = holdBackPartialTag(this.buf)
          const emit = this.buf.slice(0, this.buf.length - hold)
          if (emit) items.push({ type: 'text', text: emit })
          this.buf = this.buf.slice(this.buf.length - hold)
        }
        break
      }

      if (start > 0) {
        items.push({ type: 'text', text: this.buf.slice(0, start) })
        this.buf = this.buf.slice(start)
      }

      const end = findDsmlBlockEnd(this.buf)
      if (end < 0) {
        if (flush) {
          // 残缺块当普通文本
          if (this.buf) items.push({ type: 'text', text: this.buf })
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
  const a = s.search(new RegExp(escapeRegExp(openTag('tool_calls')) + '>'))
  const b = s.search(new RegExp(escapeRegExp(openTag('function_calls')) + '>'))
  const idxs = [a, b].filter((i) => i >= 0)
  return idxs.length ? Math.min(...idxs) : -1
}

function findDsmlBlockEnd(s: string): number {
  const closeA = closeTag('tool_calls')
  const closeB = closeTag('function_calls')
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

export function buildDsmlToolsSystemAppendix(tools: LlmOpenAiTool[]): string {
  const schemas = tools
    .map((t) =>
      JSON.stringify(
        {
          name: t.function.name,
          description: t.function.description,
          parameters: t.function.parameters,
        },
        null,
        0,
      ),
    )
    .join('\n')

  return `## Tools

You have access to a set of tools to help answer the user's question. You can invoke tools by writing a "<${DSML_TOKEN}tool_calls>" block like the following:

<${DSML_TOKEN}tool_calls>
<${DSML_TOKEN}invoke name="$TOOL_NAME">
<${DSML_TOKEN}parameter name="$PARAMETER_NAME" string="true|false">$PARAMETER_VALUE</${DSML_TOKEN}parameter>
...
</${DSML_TOKEN}invoke>
<${DSML_TOKEN}invoke name="$TOOL_NAME2">
...
</${DSML_TOKEN}invoke>
</${DSML_TOKEN}tool_calls>

String parameters should be specified as is and set \`string="true"\`. For all other types (numbers, booleans, arrays, objects), pass the value in JSON format and set \`string="false"\`.

If thinking_mode is enabled (triggered by <think>), you MUST output your complete reasoning inside <think>...</think> BEFORE any tool calls or final response.

Otherwise, output directly after </think> with tool calls or final response.

### Available Tool Schemas

${schemas}

You MUST strictly follow the above defined tool name and parameter schemas to invoke tool calls.`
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

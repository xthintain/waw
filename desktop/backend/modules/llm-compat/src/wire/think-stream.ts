/** 把上游 SSE 里交错的 reasoning / `<think>` / content 收成「先思考、后正文」。 */
export type ThinkStreamPart = { type: 'thinking' | 'text'; text: string }

const THINK_OPEN = '<think>'
const THINK_CLOSE = '</think>'

/** 流式拆 `<think>…</think>`，容忍标签被拆到多个 chunk。 */
export class ThinkTagParser {
  private buf = ''
  private inThink = false

  push(chunk: string): ThinkStreamPart[] {
    if (!chunk) return []
    this.buf += chunk
    return this.drain(false)
  }

  finish(): ThinkStreamPart[] {
    return this.drain(true)
  }

  private drain(eof: boolean): ThinkStreamPart[] {
    const out: ThinkStreamPart[] = []
    for (;;) {
      if (this.inThink) {
        const i = this.buf.indexOf(THINK_CLOSE)
        if (i >= 0) {
          const think = this.buf.slice(0, i)
          if (think) out.push({ type: 'thinking', text: think })
          this.buf = this.buf.slice(i + THINK_CLOSE.length)
          this.inThink = false
          continue
        }
        if (eof) {
          if (this.buf) out.push({ type: 'thinking', text: this.buf })
          this.buf = ''
          break
        }
        const keep = keepSuffix(this.buf, THINK_CLOSE)
        const emit = this.buf.slice(0, this.buf.length - keep.length)
        this.buf = keep
        if (emit) out.push({ type: 'thinking', text: emit })
        break
      }
      const i = this.buf.indexOf(THINK_OPEN)
      if (i >= 0) {
        const text = this.buf.slice(0, i)
        if (text) out.push({ type: 'text', text })
        this.buf = this.buf.slice(i + THINK_OPEN.length)
        this.inThink = true
        continue
      }
      if (eof) {
        if (this.buf) out.push({ type: 'text', text: this.buf })
        this.buf = ''
        break
      }
      const keep = keepSuffix(this.buf, THINK_OPEN)
      const emit = this.buf.slice(0, this.buf.length - keep.length)
      this.buf = keep
      if (emit) out.push({ type: 'text', text: emit })
      break
    }
    return out
  }
}

function keepSuffix(buf: string, token: string): string {
  const max = Math.min(buf.length, token.length - 1)
  for (let n = max; n > 0; n--) {
    const suffix = buf.slice(buf.length - n)
    if (token.startsWith(suffix)) return suffix
  }
  return ''
}

/**
 * reasoning / `<think>` 直播为 thinking；其余 content 挂起。
 * 本轮若以 tool_calls 结束，挂起内容按思考收；否则在 finish 时作正文。
 * 避免工具循环里的规划句被当成用户可见正文。
 */
export class ReasoningStreamMixer {
  private tags = new ThinkTagParser()
  private pendingText = ''
  private streamContent: boolean

  /** `streamContent=true` 时正文随 push 直播（张力：工具轮规划句会进正文）。 */
  constructor(streamContent = false) {
    this.streamContent = streamContent
  }

  push(reasoning: string | undefined, content: string | undefined): ThinkStreamPart[] {
    const out: ThinkStreamPart[] = []
    if (reasoning) out.push({ type: 'thinking', text: reasoning })
    if (!content) return out
    for (const p of this.tags.push(content)) {
      if (p.type === 'thinking') out.push(p)
      else if (this.streamContent) out.push({ type: 'text', text: p.text })
      else this.pendingText += p.text
    }
    return out
  }

  finish(as: 'text' | 'thinking' = 'text'): ThinkStreamPart[] {
    const out: ThinkStreamPart[] = []
    for (const p of this.tags.finish()) {
      if (p.type === 'thinking') out.push(p)
      else if (this.streamContent) out.push({ type: 'text', text: p.text })
      else this.pendingText += p.text
    }
    if (this.pendingText) {
      out.push({ type: as, text: this.pendingText })
      this.pendingText = ''
    }
    return out
  }
}

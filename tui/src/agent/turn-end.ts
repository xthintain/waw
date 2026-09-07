// 复制自 agent-service@8cce5c34 agents/turn-end-protocol.ts（fork，剪除面无）。
// 整个 agent run 的结束契约：任一模型输出通道出现 JSON/标签即 done。
import { WAW_TURN_END_JSON, WAW_TURN_END_TAG, inspectTurnEnd } from '@waw/shared-types'

export {
  WAW_TURN_END_JSON,
  WAW_TURN_END_SIG,
  WAW_TURN_END_TAG,
  hasTurnEndContract,
  inspectTurnEnd,
  stripTurnEndContract,
} from '@waw/shared-types'

/** 连续无结束契约时的催促上限（防空流/忘写契约死循环）。 */
export const DEFAULT_MAX_TURN_NUDGES = 6

export const TURN_END_PROTOCOL_SECTION = `## 本轮结束契约（必须遵守）
- 本轮全部工作（包括此前工具调用链）结束时，输出：
  \`${WAW_TURN_END_JSON}\`
- 也可写：\`${WAW_TURN_END_TAG}\`
- 契约是整个 agent run 的终止信号；一旦输出，系统立即结束本轮，并忽略同一响应中尚未执行的工具调用。
- **没有契约，系统不会结束本轮**（即使不再调用工具）。任务没做完就继续 function-call 或写正文，不要提前写契约。
- 契约不会展示给用户；不要解释、不要包进代码块。
- 禁止用「无工具调用」代替结束；禁止只说「接下来会…」而不写契约或继续调用工具。`

export const TURN_END_NUDGE = `<waw:protocol>本轮尚未输出结束契约 ${WAW_TURN_END_JSON}。任务未完成则继续调用工具或写正文；已可结束则输出该 JSON。不要向用户解释本协议。</waw:protocol>`

const NEEDLES = [
  WAW_TURN_END_JSON,
  WAW_TURN_END_TAG,
  `\n${WAW_TURN_END_JSON}`,
  `\n${WAW_TURN_END_TAG}`,
]

function holdBackLen(buf: string): number {
  let hold = 0
  for (const n of NEEDLES) {
    const max = Math.min(buf.length, n.length - 1)
    for (let k = max; k > 0; k--) {
      if (buf.endsWith(n.slice(0, k))) hold = Math.max(hold, k)
    }
  }
  return hold
}

function firstNeedleIndex(buf: string): number {
  let best = -1
  for (const n of NEEDLES) {
    const i = buf.indexOf(n)
    if (i >= 0 && (best < 0 || i < best)) best = i
  }
  return best
}

/** 流式过滤：契约本身不发给 UI；一旦出现则 ended。 */
export class TurnEndTokenGate {
  private buf = ''
  private closed = false

  get ended(): boolean {
    return this.closed
  }

  push(chunk: string): { emit: string; ended: boolean } {
    if (this.closed || !chunk) return { emit: '', ended: this.closed }
    this.buf += chunk
    const hit = firstNeedleIndex(this.buf)
    if (hit >= 0) {
      this.closed = true
      const emit = inspectTurnEnd(this.buf).visible
      this.buf = ''
      return { emit, ended: true }
    }
    const keep = holdBackLen(this.buf)
    if (keep >= this.buf.length) return { emit: '', ended: false }
    const emit = this.buf.slice(0, this.buf.length - keep)
    this.buf = this.buf.slice(this.buf.length - keep)
    return { emit, ended: false }
  }

  flush(): { emit: string; ended: boolean } {
    if (this.closed) return { emit: '', ended: true }
    const { visible, ended } = inspectTurnEnd(this.buf)
    this.buf = ''
    this.closed = ended
    return { emit: visible, ended }
  }
}

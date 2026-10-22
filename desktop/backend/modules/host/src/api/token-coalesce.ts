// WS 文本流合并：连续 token / thinking 按时间窗拼成一条再下发，降帧率不改协议语义。
import type { AgentStreamEvent } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('token-coalesce', 'ws', 'basic')

export const TOKEN_COALESCE_MS = 50

type CoalesceType = 'token' | 'thinking'
type CoalesceEvent = Extract<AgentStreamEvent, { type: CoalesceType }>

export class StreamTextCoalescer {
  private buffer = ''
  private requestId = ''
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly kind: CoalesceType,
    private readonly windowMs: number,
    private readonly emit: (event: CoalesceEvent) => void,
  ) {}

  push(event: CoalesceEvent): void {
    this.requestId = event.requestId
    this.buffer += event.text
    if (this.timer == null) {
      this.timer = setTimeout(() => this.flush(), this.windowMs)
    }
  }

  flush(): void {
    if (this.timer != null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.buffer) return
    const text = this.buffer
    const requestId = this.requestId
    this.buffer = ''
    log.debug(
      { requestId, kind: this.kind, len: text.length, event: 'stream.flush' },
      'coalesced stream flushed',
    )
    this.emit({ type: this.kind, text, requestId } as CoalesceEvent)
  }

  /** 丢弃未下发缓冲（重连已用快照还原，避免把已计入正文的 token 再推一次） */
  discard(): void {
    if (this.timer != null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.buffer = ''
  }

  get pending(): boolean {
    return this.buffer.length > 0
  }
}

/** 兼容旧测试/调用：固定 kind=token */
export function createTokenCoalescer(
  windowMs: number,
  emit: (event: Extract<AgentStreamEvent, { type: 'token' }>) => void,
): StreamTextCoalescer {
  return new StreamTextCoalescer('token', windowMs, (e) => {
    if (e.type === 'token') emit(e)
  })
}

/** @deprecated 使用 createTokenCoalescer / StreamTextCoalescer */
export const TokenCoalescer = createTokenCoalescer

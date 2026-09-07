// 复制自 agent-service@8cce5c34 shared/action-queue.ts（fork，剪除面无）。
// 运行动作队列：用户插队消息动态可读写队列。
// - 用户对话进行中发送的消息作为插队信号入队（user）。
// - 消费者按序取出：取到 user 时把队列里后续 user 一起取走，触发「合并重发」。
// - 每次对话结束（run 收尾）由持有方清空。
import { layerLogger } from '../logging/index.js'

const log = layerLogger('action-queue', 'sys', 'basic')

export type QueuedAction = {
  kind: 'user'
  text: string
  imageParts?: import('./llm.js').LlmUserContentPart[]
}

export class ActionQueue {
  private readonly items: QueuedAction[] = []
  /** 推送端用户消息序号（用于「已入队」回执与前端展示） */
  private seq = 0

  get length(): number {
    return this.items.length
  }

  /** 用户运行中插队消息写入队列；返回入队序号（ack 用） */
  pushUser(text: string, imageParts?: import('./llm.js').LlmUserContentPart[]): number {
    this.seq += 1
    this.items.push({ kind: 'user', text, imageParts })
    log.debug({ seq: this.seq, textLen: text.length }, 'action queued (user)')
    return this.seq
  }

  /**
   * 取队首动作。
   * - 若队首是 user：把队首连续的所有 user 一起取走（批量），返回其数组，
   *   由调用方合并重发。绝不单独返回单个 user 而留下后续 user（避免多次零碎重发）。
   * - 队列为空返回 null。
   */
  dequeue(): { kind: 'user'; actions: QueuedAction[] } | null {
    if (this.items.length === 0) return null
    // 连续 user 批量取走
    const users: QueuedAction[] = []
    while (this.items.length > 0 && this.items[0]!.kind === 'user') {
      users.push(this.items.shift() as QueuedAction)
    }
    log.debug({ count: users.length }, 'action dequeued (user batch)')
    return { kind: 'user', actions: users }
  }

  /** 是否还有动作（消费者判断是否继续） */
  hasMore(): boolean {
    return this.items.length > 0
  }

  /** 对话结束清空 */
  clear(): void {
    this.items.length = 0
    this.seq = 0
    log.debug({}, 'action queue cleared')
  }
}

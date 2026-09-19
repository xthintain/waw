// agent/action-queue.ts — the run's dynamic queue for user messages typed while
// a turn is already running. Mirrors the web-agent's `ActionQueue` strategy: the
// queue is writable while the run loop is streaming, and the runner drains it at
// the start of every turn, batching consecutive entries into one merged request
// plus a priority reminder so the model answers them within the same run rather
// than dropping or re-spawning a new one.
//
// The TUI fork is standalone (no @waw/shared-types / agent-service imports), so
// this is a self-contained subset: no attachments / image parts.

export interface QueuedUserInput {
  text: string
}

export class ActionQueue {
  private readonly items: QueuedUserInput[] = []
  /** Push-side user sequence number (for ack/mirrors the web-agent's seq). */
  private seq = 0

  get length(): number {
    return this.items.length
  }

  /** Enqueue a user message typed during a live run; returns the seq (ack). */
  push(text: string): number {
    this.seq += 1
    this.items.push({ text })
    return this.seq
  }

  /**
   * Take the queued user messages as one batch. Consecutive entries are drained
   * together so the caller merges a single interjection instead of re-sending
   * many fragmented ones — same batching rule as the web-agent's `dequeue`.
   */
  dequeue(): QueuedUserInput[] {
    if (this.items.length === 0) return []
    const batch: QueuedUserInput[] = []
    while (this.items.length > 0) batch.push(this.items.shift()!)
    return batch
  }

  /** Whether anything is still queued (drives whether the run loop continues). */
  hasMore(): boolean {
    return this.items.length > 0
  }

  /** Clear the queue (run cleanup). */
  clear(): void {
    this.items.length = 0
    this.seq = 0
  }
}

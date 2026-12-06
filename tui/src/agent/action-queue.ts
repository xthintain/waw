// agent/action-queue.ts — the run's dynamic queue for user messages typed while
// a turn is already running. Mirrors the web-agent's `ActionQueue` strategy: the
// queue is writable while the run loop is streaming, and the runner drains it at
// the start of every turn, batching consecutive entries into one merged request
// plus a priority reminder so the model answers them within the same run rather
// than dropping or re-spawning a new one.
//
// The TUI fork is standalone (no @waw/shared-types / agent-service imports), so
// the attachment shape is declared structurally here: the host resolves stored
// ids into these rows before pushing, exactly like a normal turn's `attachments`.
import type { LlmUserContent } from '@waw/llm-compat'

/** One file attached to a user turn, as the runner needs it. */
export interface TurnAttachment {
  id: string
  filename: string
  contentType: string
  size: number
  /** Absolute local path — the model can read it with fs / shell tools. */
  path: string
}

export interface QueuedUserInput {
  text: string
  /**
   * Files sent with the interjection.
   *
   * Without this the queued turn reached the model as text only while the
   * transcript showed the chips: the user believed the screenshot was sent.
   */
  attachments?: TurnAttachment[]
  /**
   * Prebuilt content for this interjection (images inlined as `image_url`,
   * other files as path lines). Built by the feed when the attachment ids were
   * still resolvable, because by the time the run drains the queue the ids are
   * no longer its business.
   */
  content?: LlmUserContent
}

export class ActionQueue {
  private readonly items: QueuedUserInput[] = []
  /** Push-side user sequence number (for ack/mirrors the web-agent's seq). */
  private seq = 0
  /**
   * Entries whose files are still being resolved.
   *
   * The text goes in immediately (so the ack is honest and a fast drain cannot
   * lose it) and the attachments land a moment later. While this is non-zero
   * the queue refuses to hand anything out: draining then would answer the
   * interjection as text only, and the caller would have no way to add the
   * screenshot afterwards. `hasMore()` stays true for the same reason, so a
   * run does not end while a queued turn is still incomplete.
   */
  private pendingAttach = 0

  get length(): number {
    return this.items.length
  }

  /** A batch is being filled with files; drain must wait for it. */
  beginAttach(): void {
    this.pendingAttach += 1
  }

  endAttach(): void {
    if (this.pendingAttach > 0) this.pendingAttach -= 1
  }

  /** Enqueue a user message typed during a live run; returns the seq (ack). */
  push(text: string, attachments?: TurnAttachment[], content?: LlmUserContent): number {
    const { seq, item } = this.enqueue(text)
    if (attachments && attachments.length > 0) item.attachments = attachments
    if (content !== undefined) item.content = content
    return seq
  }

  /**
   * Enqueue the text NOW and let the caller fill in its files afterwards.
   *
   * Resolving attachment ids is I/O, and the entry must already be in the queue
   * when the run asks for its next batch — otherwise a fast drain would answer
   * the interjection without its screenshot, which is exactly the bug this
   * shape exists to prevent. The returned item is the live object, so assigning
   * `attachments` / `content` later is visible to the drain.
   */
  enqueue(text: string): { seq: number; item: QueuedUserInput } {
    this.seq += 1
    const item: QueuedUserInput = { text }
    this.items.push(item)
    return { seq: this.seq, item }
  }

  /**
   * Take the queued user messages as one batch. Consecutive entries are drained
   * together so the caller merges a single interjection instead of re-sending
   * many fragmented ones — same batching rule as the web-agent's `dequeue`.
   */
  dequeue(): QueuedUserInput[] {
    if (this.items.length === 0 || this.pendingAttach > 0) return []
    const batch: QueuedUserInput[] = []
    while (this.items.length > 0) batch.push(this.items.shift()!)
    return batch
  }

  /** Whether anything is still queued (drives whether the run loop continues). */
  hasMore(): boolean {
    return this.items.length > 0 || this.pendingAttach > 0
  }

  /** Clear the queue (run cleanup). */
  clear(): void {
    this.items.length = 0
    this.seq = 0
    this.pendingAttach = 0
  }
}

/**
 * The host's event fan-out: sequence numbers, replay, and text coalescing.
 *
 * The web agent pushes `AgentStreamEvent` over a WebSocket and can afford one
 * frame per token because the transport is duplex and the client rebinds by
 * `requestId`. The TUI host uses SSE, which is one-way — so it has to earn the
 * same properties a different way:
 *
 * - **A cursor.** `GET /events?after=<seq>` (or the standard `Last-Event-ID`
 *   header) replays what the client missed. Reconnecting used to mean "the
 *   stream silently restarts at now" — a turn that ran while the desktop was
 *   restarting simply vanished from the transcript.
 * - **Coalescing.** Consecutive `text` / `thinking` deltas for one run are
 *   merged for ~50 ms before hitting the wire, exactly like
 *   `services/agent-service/src/api/token-coalesce.ts`. The frames stay deltas
 *   (the reducer still merges them); only the frame rate changes.
 *
 * The buffer is deliberately small and in-memory: it covers a client that
 * blinked, not a client that was gone. A cursor older than the buffer reports a
 * gap rather than pretending the replay is complete.
 */
import type { AgentEvent } from '../feed/events.js'

/** One buffered frame, in publish order. `seq` is 1-based and never reused. */
export interface HostFrame {
  seq: number
  event: AgentEvent
}

export type FrameSink = (frame: HostFrame) => void

export const TOKEN_COALESCE_MS = 50
const DEFAULT_CAPACITY = 2048

type Key = string

function ownerKey(event: AgentEvent): Key | null {
  if (!event.sessionId && !event.requestId) return null
  return `${event.sessionId ?? ''}|${event.requestId ?? ''}`
}

/**
 * The coalescable part of an event, if it has one.
 *
 * Only bare deltas qualify. A `thinking` block carrying `ms` is a SETTLED
 * segment (the reducer stamps it), so merging it with the next delta would
 * erase the boundary the UI draws; it flushes instead.
 */
function deltaOf(event: AgentEvent): { kind: 'text' | 'thinking'; text: string } | null {
  if (event.type !== 'block') return null
  const block = event.block
  if (block.kind === 'text') return block.text ? { kind: 'text', text: block.text } : null
  if (block.kind === 'thinking' && block.ms === undefined) {
    return block.text ? { kind: 'thinking', text: block.text } : null
  }
  return null
}

export class EventHub {
  private readonly ring: HostFrame[] = []
  private readonly subs = new Set<FrameSink>()
  private readonly carry = new Map<
    Key,
    { event: AgentEvent; text: string; timer: NodeJS.Timeout }
  >()
  private seq = 0

  constructor(
    private readonly opts: {
      capacity?: number
      coalesceMs?: number
      /** Injectable for tests; defaults to the real clock. */
      schedule?: (fn: () => void, ms: number) => NodeJS.Timeout
    } = {},
  ) {}

  /** The newest sequence number handed out (0 before the first event). */
  get latestSeq(): number {
    return this.seq
  }

  /** The oldest sequence number still replayable, or `latestSeq + 1` when empty. */
  get oldestSeq(): number {
    return this.ring[0]?.seq ?? this.seq + 1
  }

  /**
   * Publish an event.
   *
   * A delta is merged into its run's pending frame and flushed on the timer; any
   * other event flushes its run first, so the transcript never receives a later
   * block before the text that preceded it.
   */
  publish(event: AgentEvent): void {
    const delta = deltaOf(event)
    if (delta) {
      this.pushDelta(event, delta)
      return
    }
    const key = ownerKey(event)
    // A global event (no run) still must not overtake text that was emitted
    // before it, so everything pending goes out first.
    if (key) this.flush(key)
    else this.flushAll()
    this.append(event)
  }

  /** Append without coalescing (used by pings, which are not conversation state). */
  append(event: AgentEvent): HostFrame {
    this.seq += 1
    const frame = { seq: this.seq, event }
    this.ring.push(frame)
    const capacity = this.opts.capacity ?? DEFAULT_CAPACITY
    if (this.ring.length > capacity) this.ring.splice(0, this.ring.length - capacity)
    for (const cb of this.subs) cb(frame)
    return frame
  }

  /** Frames the client has not seen yet. `after = 0` means "everything buffered". */
  replay(after: number): HostFrame[] {
    if (after <= 0) return [...this.ring]
    return this.ring.filter((frame) => frame.seq > after)
  }

  /**
   * Replay what this cursor missed, then follow live.
   *
   * Replay and subscription are one synchronous step, so no event can slip
   * between them (Node runs both in the same tick).
   */
  subscribe(after: number, cb: FrameSink): () => void {
    for (const frame of this.replay(after)) cb(frame)
    this.subs.add(cb)
    return () => {
      this.subs.delete(cb)
    }
  }

  /** True when `after` predates the buffer, so a replay cannot be complete. */
  hasGap(after: number): boolean {
    return after > 0 && after < this.oldestSeq - 1
  }

  /** Emit every pending delta now (shutdown, or a client asking for a snapshot). */
  flushAll(): void {
    for (const key of [...this.carry.keys()]) this.flush(key)
  }

  /** Drop pending text without emitting it (the stream is being torn down). */
  discard(): void {
    for (const { timer } of this.carry.values()) clearTimeout(timer)
    this.carry.clear()
  }

  get subscriberCount(): number {
    return this.subs.size
  }

  private pushDelta(event: AgentEvent, delta: { kind: 'text' | 'thinking'; text: string }): void {
    const key = ownerKey(event)
    if (!key) {
      this.append(event)
      return
    }
    const pending = this.carry.get(key)
    if (pending) {
      pending.event = event
      pending.text += delta.text
      return
    }
    const schedule = this.opts.schedule ?? ((fn, ms) => setTimeout(fn, ms))
    const timer = schedule(() => this.flush(key), this.opts.coalesceMs ?? TOKEN_COALESCE_MS)
    timer.unref?.()
    this.carry.set(key, { event, text: delta.text, timer })
  }

  private flush(key: Key): void {
    const pending = this.carry.get(key)
    if (!pending) return
    clearTimeout(pending.timer)
    this.carry.delete(key)
    const { event, text } = pending
    if (event.type !== 'block') return
    const kind = event.block.kind === 'thinking' ? 'thinking' : 'text'
    this.append({ ...event, block: { kind, text } } as AgentEvent)
  }
}

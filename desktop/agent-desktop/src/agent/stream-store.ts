/**
 * In-flight streaming content, outside the reducer.
 *
 * Every text/thinking delta used to dispatch into the app reducer, which
 * changed the whole `AppState` identity ~20×/s while a run streamed — and every
 * `useDesktop()` consumer re-rendered for content only one card displays.
 *
 * Deltas now accumulate HERE (per conversation); the components that draw the
 * streaming turn subscribe through `useSyncExternalStore`, and everything else
 * sees state change only at real boundaries — a tool card, a run end — when the
 * buffer is committed back into the reducer as one action.
 */
import { GEN_IDLE_GAP_MS } from '../lib/gen-timing'
import { estimateTokens } from '../lib/token-estimate'
import type { ThinkingPart } from '../types'

/** Notify cadence for subscribers. Host already coalesces to 50ms; this keeps
 * the render rate well under that while staying visually smooth. */
export const STREAM_FLUSH_MS = 80

export interface StreamSnapshot {
  /** Live text appended since the last commit. */
  text: string
  /** Live thinking parts (same shape the reducer keeps on the message). */
  thinking: ThinkingPart[]
}

const EMPTY: StreamSnapshot = { text: '', thinking: [] }

/** What a commit hands the reducer: content plus the time spent producing it. */
export interface StreamTake extends StreamSnapshot {
  /**
   * Wall-clock ms spent between the deltas of THIS burst, measured where they
   * arrive. Gap timing at commit time cannot work: the reducer only sees one
   * commit per boundary, so its "gap" spans tool calls and human waits.
   */
  activeMs: number
}

interface StreamBuffer {
  text: string
  thinking: ThinkingPart[]
  /** Published snapshot; identity changes only when content is flushed. */
  snapshot: StreamSnapshot
  /** Accumulated time between consecutive deltas of the current burst. */
  activeMs: number
  /** Arrival time of the previous delta; null before the first of a burst. */
  lastDeltaAt: number | null
}

const buffers = new Map<string, StreamBuffer>()
const listeners = new Map<string, Set<() => void>>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()

function bufferFor(sessionId: string): StreamBuffer {
  let buffer = buffers.get(sessionId)
  if (!buffer) {
    buffer = { text: '', thinking: [], snapshot: EMPTY, activeMs: 0, lastDeltaAt: null }
    buffers.set(sessionId, buffer)
  }
  return buffer
}

/**
 * Charge the time since the previous delta to this burst.
 *
 * A tool call, HITL answer or run end commits this buffer and resets `lastDeltaAt`,
 * so within one buffer every positive gap IS generation time — including the
 * multi-second gaps of a slow model, which the old 1.5s cutoff discarded (the
 * meter then divided a few tokens by the 400ms floor and read absurdly high).
 * Only a real stall (sleep, debugger, frozen host) is treated as a new burst.
 */
function noteDelta(buffer: StreamBuffer, now: number): void {
  if (buffer.lastDeltaAt != null) {
    const gap = now - buffer.lastDeltaAt
    if (gap > 0 && gap <= GEN_IDLE_GAP_MS) buffer.activeMs += gap
  }
  buffer.lastDeltaAt = now
}

function scheduleFlush(sessionId: string): void {
  if (timers.has(sessionId)) return
  timers.set(
    sessionId,
    setTimeout(() => {
      timers.delete(sessionId)
      flush(sessionId)
    }, STREAM_FLUSH_MS),
  )
}

function flush(sessionId: string): void {
  const buffer = buffers.get(sessionId)
  if (!buffer) return
  // Republish only when something is actually buffered: an empty buffer keeps
  // its snapshot identity so subscribers skip the render entirely.
  if (buffer.text || buffer.thinking.length > 0) {
    buffer.snapshot = {
      text: buffer.text,
      thinking: [...buffer.thinking],
    }
  }
  const set = listeners.get(sessionId)
  if (set) for (const listener of set) listener()
}

/** Append assistant text since the last boundary. */
export function appendStreamText(sessionId: string, text: string): void {
  if (!text) return
  const buffer = bufferFor(sessionId)
  buffer.text += text
  noteDelta(buffer, Date.now())
  scheduleFlush(sessionId)
}

/** Append thinking text; merges into the streaming part like the reducer does. */
export function appendStreamThinking(sessionId: string, text: string): void {
  if (!text) return
  const buffer = bufferFor(sessionId)
  const thinking = [...buffer.thinking]
  const last = thinking[thinking.length - 1]
  if (last && last.status === 'streaming') {
    thinking[thinking.length - 1] = { ...last, text: last.text + text }
  } else {
    thinking.push({
      id: crypto.randomUUID(),
      text,
      status: 'streaming',
      startedAt: Date.now(),
    })
  }
  buffer.thinking = thinking
  noteDelta(buffer, Date.now())
  scheduleFlush(sessionId)
}

/** Current snapshot; stable identity between flushes (useSyncExternalStore). */
export function getStreamSnapshot(sessionId: string): StreamSnapshot {
  return buffers.get(sessionId)?.snapshot ?? EMPTY
}

/**
 * What the buffered (uncommitted) turn contributes right now.
 *
 * The reducer only learns about output at commit boundaries, so a tok/s meter
 * reading usage alone stays empty for the whole of a long text stream. These
 * are the same numbers that commit will carry, computed on demand.
 */
export function getStreamStats(sessionId: string): { tokens: number; activeMs: number } {
  const buffer = buffers.get(sessionId)
  if (!buffer) return { tokens: 0, activeMs: 0 }
  let tokens = estimateTokens(buffer.text)
  for (const part of buffer.thinking) tokens += estimateTokens(part.text)
  return { tokens, activeMs: buffer.activeMs }
}

export function subscribeStream(sessionId: string, listener: () => void): () => void {
  let set = listeners.get(sessionId)
  if (!set) {
    set = new Set()
    listeners.set(sessionId, set)
  }
  set.add(listener)
  return () => {
    set!.delete(listener)
    if (set!.size === 0) listeners.delete(sessionId)
  }
}

/**
 * Hand the buffered turn content to the reducer and clear the buffer.
 *
 * Returns null when nothing is pending. The caller dispatches
 * `assistant-stream-commit` with the result in the SAME task: React renders
 * once, seeing the committed message and an empty buffer — never both copies.
 */
export function takeStream(sessionId: string): StreamTake | null {
  const buffer = buffers.get(sessionId)
  if (!buffer || (!buffer.text && buffer.thinking.length === 0)) return null
  const taken: StreamTake = {
    text: buffer.text,
    thinking: buffer.thinking,
    activeMs: buffer.activeMs,
  }
  buffer.text = ''
  buffer.thinking = []
  buffer.snapshot = EMPTY
  // The burst is committed: the next delta starts a new one, and the time
  // between the two (a tool call, a HITL answer) is not generation.
  buffer.activeMs = 0
  buffer.lastDeltaAt = null
  // The timer (if armed) would flush an empty buffer; drop it so an idle
  // conversation does not wake a subscriber for nothing.
  const timer = timers.get(sessionId)
  if (timer !== undefined) {
    clearTimeout(timer)
    timers.delete(sessionId)
  }
  return taken
}

/** Test seam: drop every buffer and listener. */
export function resetStreamBuffers(): void {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  buffers.clear()
  listeners.clear()
}

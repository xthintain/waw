/** 展示预览索引：工作区文件只记路径，GET 时从原文件流式读。不复制、不移动、不进上传库。 */
import { layerLogger } from '@desktop/shared/logger'
import { logPresentAudit } from './present-audit'

const log = layerLogger('present-artifact', 'tool', 'basic')

const MAX_TOTAL_BYTES = 48 * 1024 * 1024

/** HITL 等待期：无人选择/中断则到期清索引（iframe 已嵌入的 data URL 不受影响） */
export const PRESENT_HOLD_TTL_MS = 30 * 60 * 1000
/** 选择/中断之后：给晚到的预览 GET 留窗口 */
export const PRESENT_GRACE_TTL_MS = 60 * 1000
/** 定时扫过期条目，防止单次 timer 丢失 */
export const PRESENT_SWEEP_MS = 15 * 1000

export type PresentDropReason = 'hold_ttl' | 'resolved_grace' | 'sweep' | 'explicit'

export type PresentCachePhase = 'hold' | 'grace'

export type PresentArtifact = {
  userId: string
  mime: string
  filename: string
  /** 写入时的可写根；GET 再校验 path 未逃逸 */
  roots: string[]
  sessionId?: string
  requestId?: string
  itemKind: string
  origin: 'workspace' | 'https' | 'data_url'
  relPath?: string
  url?: string
  contentSha256?: string
} & ({ source: 'path'; absPath: string; size: number } | { source: 'bytes'; body: Buffer })

type CallSlot = {
  items: Map<string, PresentArtifact>
  phase: PresentCachePhase
  expiresAt: number
  timer?: ReturnType<typeof setTimeout>
}

export interface PresentArtifactStoreOptions {
  holdTtlMs?: number
  graceTtlMs?: number
  sweepMs?: number
  now?: () => number
}

export class PresentArtifactStore {
  private readonly byCall = new Map<string, CallSlot>()
  private totalBytes = 0
  private readonly sweepTimer: ReturnType<typeof setInterval>
  private readonly holdTtlMs: number
  private readonly graceTtlMs: number
  private readonly now: () => number

  constructor(opts: PresentArtifactStoreOptions = {}) {
    this.holdTtlMs = opts.holdTtlMs ?? PRESENT_HOLD_TTL_MS
    this.graceTtlMs = opts.graceTtlMs ?? PRESENT_GRACE_TTL_MS
    this.now = opts.now ?? Date.now
    const sweepMs = opts.sweepMs ?? PRESENT_SWEEP_MS
    this.sweepTimer = setInterval(() => this.sweepExpired(), sweepMs)
    this.sweepTimer.unref?.()
  }

  dispose(): void {
    clearInterval(this.sweepTimer)
    for (const callId of [...this.byCall.keys()]) this.dropNow(callId, 'explicit')
  }

  put(
    callId: string,
    itemId: string,
    art: PresentArtifact,
  ): { ok: true } | { ok: false; error: string } {
    const add = art.source === 'bytes' ? art.body.length : 0
    let slot = this.byCall.get(callId)
    const prev = slot?.items.get(itemId)
    const prevBytes = prev?.source === 'bytes' ? prev.body.length : 0
    if (this.totalBytes - prevBytes + add > MAX_TOTAL_BYTES) {
      return { ok: false, error: `展示预览缓存已满（>${MAX_TOTAL_BYTES} bytes）` }
    }
    if (!slot) {
      slot = {
        items: new Map(),
        phase: 'hold',
        expiresAt: this.now() + this.holdTtlMs,
      }
      this.byCall.set(callId, slot)
      this.arm(callId)
    }
    if (prev?.source === 'bytes') this.totalBytes -= prev.body.length
    slot.items.set(itemId, art)
    this.totalBytes += add
    log.debug(
      {
        callId,
        itemId,
        source: art.source,
        bytes: add,
        total: this.totalBytes,
        phase: slot.phase,
        expiresAt: slot.expiresAt,
        event: 'present.artifact.put',
      },
      'present artifact indexed',
    )
    return { ok: true }
  }

  get(userId: string, callId: string, itemId: string): PresentArtifact | undefined {
    const art = this.byCall.get(callId)?.items.get(itemId)
    if (!art || art.userId !== userId) return undefined
    return art
  }

  /** HITL 已结束：dataUrl 字节 60s 内清；工作区路径索引再留 hold，方便对话里继续出图 */
  scheduleDrop(callId: string): void {
    const slot = this.byCall.get(callId)
    if (!slot) return
    const hasBytes = [...slot.items.values()].some((a) => a.source === 'bytes')
    slot.phase = 'grace'
    slot.expiresAt = this.now() + (hasBytes ? this.graceTtlMs : this.holdTtlMs)
    this.arm(callId)
  }

  dropNow(callId: string, reason: PresentDropReason = 'explicit'): void {
    const slot = this.byCall.get(callId)
    if (!slot) return
    if (slot.timer) {
      clearTimeout(slot.timer)
      slot.timer = undefined
    }
    const first = [...slot.items.values()][0]
    logPresentAudit('present.dropped', {
      callId,
      requestId: first?.requestId,
      sessionId: first?.sessionId,
      userId: first?.userId,
      reason,
      phase: slot.phase,
      items: [...slot.items.entries()].map(([itemId, art]) => ({
        itemId,
        itemKind: art.itemKind,
        origin: art.origin,
        relPath: art.relPath,
        absPath: art.source === 'path' ? art.absPath : undefined,
        contentSha256: art.contentSha256,
        mime: art.mime,
        filename: art.filename,
        size: art.source === 'path' ? art.size : art.body.length,
      })),
    })
    for (const art of slot.items.values()) {
      if (art.source === 'bytes') this.totalBytes -= art.body.length
    }
    this.byCall.delete(callId)
  }

  /** 测试/排障：当前相位与到期点 */
  inspect(
    callId: string,
  ): { phase: PresentCachePhase; expiresAt: number; size: number } | undefined {
    const slot = this.byCall.get(callId)
    if (!slot) return undefined
    return { phase: slot.phase, expiresAt: slot.expiresAt, size: slot.items.size }
  }

  sweepExpired(): void {
    const t = this.now()
    for (const [callId, slot] of this.byCall) {
      if (t >= slot.expiresAt) this.dropNow(callId, 'sweep')
    }
  }

  private arm(callId: string): void {
    const slot = this.byCall.get(callId)
    if (!slot) return
    if (slot.timer) {
      clearTimeout(slot.timer)
      slot.timer = undefined
    }
    const delay = Math.max(0, slot.expiresAt - this.now())
    slot.timer = setTimeout(() => {
      slot.timer = undefined
      const cur = this.byCall.get(callId)
      if (!cur) return
      const reason: PresentDropReason = cur.phase === 'grace' ? 'resolved_grace' : 'hold_ttl'
      this.dropNow(callId, reason)
    }, delay)
    slot.timer.unref?.()
  }
}

export const presentArtifactStore = new PresentArtifactStore()

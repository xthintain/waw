/** 上游 SSE 调试库：原样落盘请求体 + 完整 SSE，只保留最近 TTL（默认 30 分钟）。 */
import { createWriteStream } from 'node:fs'
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { LlmReasoningEffort, LlmWireFormat } from '../types'

export const SSE_DEBUG_TTL_MS = 30 * 60 * 1000
export const SSE_DEBUG_DIR_MODE = 0o700
export const SSE_DEBUG_FILE_MODE = 0o600
// 默认放在用户私有目录（~/.waw/sse-debug），避免共享 /tmp 下被本机其他用户读取。
export const DEFAULT_SSE_DEBUG_DIR = join(homedir(), '.waw', 'sse-debug')

const SECRET_KEY = /^(api[_-]?key|authorization|token|secret|password|cookie)$/i

export interface SseCaptureMeta {
  url: string
  wireFormat: LlmWireFormat
  model?: string
  presetId?: string
  reasoningEffort?: LlmReasoningEffort
  status?: number
}

export interface SseCaptureRecord {
  id: string
  startedAt: string
  endedAt?: string
  bytes: number
  dir: string
  meta: SseCaptureMeta
}

type ProcessEnv = Record<string, string | undefined>

export function sseDebugEnabled(env: ProcessEnv = process.env): boolean {
  for (const raw of [env.LLM_SSE_DEBUG, env.WAW_SSE_CAPTURE]) {
    const v = (raw ?? '').trim().toLowerCase()
    if (v === '1' || v === 'true' || v === 'on') return true
  }
  return false
}

export function sseDebugDir(env: ProcessEnv = process.env): string {
  const d = env.LLM_SSE_DEBUG_DIR?.trim()
  return d || DEFAULT_SSE_DEBUG_DIR
}

export function sseDebugTtlMs(env: ProcessEnv = process.env): number {
  const n = Number(env.LLM_SSE_DEBUG_TTL_MS)
  return Number.isFinite(n) && n > 0 ? n : SSE_DEBUG_TTL_MS
}

export function redactForDebug(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactForDebug)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) ? '[redacted]' : redactForDebug(v)
  }
  return out
}

export class SseDebugStore {
  constructor(
    private readonly dir: string,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** 边读边写完整 SSE；解析失败不影响落盘。 */
  capture(
    body: ReadableStream<Uint8Array>,
    meta: SseCaptureMeta,
    requestBody?: unknown,
  ): ReadableStream<Uint8Array> {
    const startedAt = this.now()
    const id = `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}_${Math.random().toString(36).slice(2, 8)}`
    const capDir = join(this.dir, id)
    let bytes = 0
    let ended = false
    const file = join(capDir, 'response.sse')
    const pending: Uint8Array[] = []
    let writer: ReturnType<typeof createWriteStream> | undefined
    // A debug tap must never take the process down. An `error` event on a
    // Writable with no listener is an uncaughtException, and the events that
    // fire it — ENOSPC, a /tmp quota, permissions changing after open — are
    // exactly the conditions a capture is most likely to meet. Once broken we
    // keep parsing and drop the bytes.
    let broken = false

    const drain = (): void => {
      if (broken) {
        pending.length = 0
        return
      }
      if (!writer) return
      for (const c of pending) writer.write(c)
      pending.length = 0
    }

    const writeChunk = (chunk: Uint8Array): void => {
      pending.push(chunk)
      drain()
    }

    const boot = this.bootCapture(capDir, id, startedAt, meta, requestBody)
      .then(() => {
        writer = createWriteStream(file, { mode: SSE_DEBUG_FILE_MODE })
        writer.on('error', () => {
          broken = true
          pending.length = 0
        })
        drain()
      })
      .catch(() => undefined)

    const finish = (): void => {
      if (ended) return
      ended = true
      void boot.then(async () => {
        drain()
        await new Promise<void>((resolve) => {
          if (!writer || broken) {
            resolve()
            return
          }
          writer.end(() => resolve())
        })
        const rec: SseCaptureRecord = {
          id,
          startedAt: new Date(startedAt).toISOString(),
          endedAt: new Date(this.now()).toISOString(),
          bytes,
          dir: capDir,
          meta,
        }
        await writeFile(join(capDir, 'meta.json'), JSON.stringify(rec, null, 2), {
          encoding: 'utf8',
          mode: SSE_DEBUG_FILE_MODE,
        }).catch(() => undefined)
      })
    }

    const reader = body.getReader()
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        let done = false
        let value: Uint8Array | undefined
        try {
          ;({ done, value } = await reader.read())
        } catch (err) {
          // The upstream stream failed MID-ANSWER. Without this the tap never
          // finalised: the tail was lost, the fd stayed open and meta.json kept
          // its initial `bytes: 0` with no `endedAt`.
          finish()
          controller.error(err)
          return
        }
        if (done) {
          finish()
          controller.close()
          return
        }
        if (value && value.byteLength) {
          bytes += value.byteLength
          writeChunk(value)
        }
        controller.enqueue(value)
      },
      cancel: async (reason) => {
        finish()
        await reader.cancel(reason).catch(() => undefined)
      },
    })
  }

  async list(now = this.now()): Promise<SseCaptureRecord[]> {
    await this.prune(now)
    let names: string[] = []
    try {
      names = await readdir(this.dir)
    } catch {
      return []
    }
    const out: SseCaptureRecord[] = []
    for (const name of names) {
      const rec = await this.readMeta(join(this.dir, name))
      if (rec) out.push(rec)
    }
    out.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    return out
  }

  async prune(now = this.now()): Promise<number> {
    let names: string[] = []
    try {
      names = await readdir(this.dir)
    } catch {
      return 0
    }
    const cutoff = now - this.ttlMs
    let removed = 0
    for (const name of names) {
      const capDir = join(this.dir, name)
      const rec = await this.readMeta(capDir)
      // Age the capture by its recorded startedAt ONLY. Falling back to the
      // directory's wall-clock mtime mixed two clocks: with an injected fake
      // clock (tests, or a store constructed with a custom `now`) the real
      // mtime always sits after the cutoff, so an expired capture randomly
      // survived its prune depending on whether meta.json had flushed yet.
      let started = rec ? Date.parse(rec.startedAt) : NaN
      if (!Number.isFinite(started)) {
        // A capture whose meta.json never landed (crash during boot) still takes
        // disk. Age it by the directory itself so it cannot live forever.
        try {
          started = (await stat(capDir)).mtimeMs
        } catch {
          continue
        }
      }
      if (started < cutoff) {
        await rm(capDir, { recursive: true, force: true }).catch(() => undefined)
        removed++
      }
    }
    return removed
  }

  private async bootCapture(
    capDir: string,
    id: string,
    startedAt: number,
    meta: SseCaptureMeta,
    requestBody?: unknown,
  ): Promise<void> {
    await this.prune(startedAt)
    await mkdir(this.dir, { recursive: true, mode: SSE_DEBUG_DIR_MODE })
    await chmod(this.dir, SSE_DEBUG_DIR_MODE).catch(() => undefined)
    await mkdir(capDir, { recursive: true, mode: SSE_DEBUG_DIR_MODE })
    await chmod(capDir, SSE_DEBUG_DIR_MODE).catch(() => undefined)
    const rec: SseCaptureRecord = {
      id,
      startedAt: new Date(startedAt).toISOString(),
      bytes: 0,
      dir: capDir,
      meta,
    }
    await writeFile(join(capDir, 'meta.json'), JSON.stringify(rec, null, 2), {
      encoding: 'utf8',
      mode: SSE_DEBUG_FILE_MODE,
    })
    if (requestBody !== undefined) {
      await writeFile(
        join(capDir, 'request.json'),
        JSON.stringify(redactForDebug(requestBody), null, 2),
        { encoding: 'utf8', mode: SSE_DEBUG_FILE_MODE },
      )
    }
  }

  async captureError(meta: SseCaptureMeta, requestBody: unknown, errorText: string): Promise<void> {
    const startedAt = this.now()
    const id = `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}_${Math.random().toString(36).slice(2, 8)}`
    const capDir = join(this.dir, id)
    await this.bootCapture(capDir, id, startedAt, meta, requestBody)
    await writeFile(join(capDir, 'error.txt'), errorText.slice(0, 8_000), {
      encoding: 'utf8',
      mode: SSE_DEBUG_FILE_MODE,
    }).catch(() => undefined)
    const rec: SseCaptureRecord = {
      id,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date(this.now()).toISOString(),
      bytes: 0,
      dir: capDir,
      meta,
    }
    await writeFile(join(capDir, 'meta.json'), JSON.stringify(rec, null, 2), {
      encoding: 'utf8',
      mode: SSE_DEBUG_FILE_MODE,
    }).catch(() => undefined)
  }

  private async readMeta(capDir: string): Promise<SseCaptureRecord | undefined> {
    try {
      const raw = await readFile(join(capDir, 'meta.json'), 'utf8')
      return JSON.parse(raw) as SseCaptureRecord
    } catch {
      return undefined
    }
  }
}

let defaultStore: SseDebugStore | undefined

export function getSseDebugStore(): SseDebugStore {
  if (!defaultStore) {
    defaultStore = new SseDebugStore(sseDebugDir(), sseDebugTtlMs())
  }
  return defaultStore
}

/**
 * 未启用时原样返回；启用时边解析边把完整 SSE 写入 TTL 窗口目录。
 * 落盘失败不影响上游解析。
 */
export function captureSseResponse(
  body: ReadableStream<Uint8Array>,
  meta: SseCaptureMeta,
  requestBody?: unknown,
): ReadableStream<Uint8Array> {
  if (!sseDebugEnabled()) return body
  try {
    return getSseDebugStore().capture(body, meta, requestBody)
  } catch {
    return body
  }
}

/** HTTP 非 2xx 时仍落盘 request.json，便于排查 vision 400。 */
export function captureFailedLlmRequest(
  meta: SseCaptureMeta,
  requestBody: unknown,
  errorText: string,
): void {
  if (!sseDebugEnabled()) return
  void getSseDebugStore()
    .captureError(meta, requestBody, errorText)
    .catch(() => undefined)
}

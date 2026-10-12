// OCR 临时对话：SQLite 存储，默认 TTL 30 分钟；不参与下次识别的 messages。
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('ocr-conversation-store', 'db', 'basic')

// Vitest/Vite 会把 `import 'node:sqlite'` 误解析成 `sqlite`；走 Node 内置加载。
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
type DatabaseSync = import('node:sqlite').DatabaseSync

export type OcrConversationRecord = {
  id: string
  sessionId: string | null
  model: string
  imagePath: string
  prompt: string
  requestSummaryJson: string
  responseText: string
  reasoning: string | null
  promptTokens: number | null
  completionTokens: number | null
  createdAt: number
  expiresAt: number
}

export type InsertOcrConversationInput = {
  sessionId?: string
  model: string
  imagePath: string
  prompt: string
  requestSummary: Record<string, unknown>
  responseText: string
  reasoning?: string | null
  promptTokens?: number
  completionTokens?: number
  nowMs?: number
  ttlSeconds: number
}

export class OcrConversationStore {
  private readonly db: DatabaseSync

  constructor(sqlitePath: string) {
    mkdirSync(dirname(sqlitePath), { recursive: true })
    this.db = new DatabaseSync(sqlitePath)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ocr_conversations (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT,
        model TEXT NOT NULL,
        image_path TEXT NOT NULL,
        prompt TEXT NOT NULL,
        request_summary_json TEXT NOT NULL,
        response_text TEXT NOT NULL,
        reasoning TEXT,
        prompt_tokens INTEGER,
        completion_tokens INTEGER,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ocr_conversations_expires_at
        ON ocr_conversations(expires_at);
    `)
    log.debug({ sqlitePath }, 'ocr conversation store initialized')
  }

  purgeExpired(nowMs = Date.now()): number {
    const result = this.db.prepare('DELETE FROM ocr_conversations WHERE expires_at <= ?').run(nowMs)
    const n = Number(result.changes ?? 0)
    if (n > 0) log.debug({ purged: n }, 'ocr conversations purged')
    return n
  }

  insert(input: InsertOcrConversationInput): OcrConversationRecord {
    const now = input.nowMs ?? Date.now()
    this.purgeExpired(now)
    const id = randomUUID()
    const expiresAt = now + Math.floor(input.ttlSeconds * 1000)
    const row: OcrConversationRecord = {
      id,
      sessionId: input.sessionId?.trim() || null,
      model: input.model,
      imagePath: input.imagePath,
      prompt: input.prompt,
      requestSummaryJson: JSON.stringify(input.requestSummary),
      responseText: input.responseText,
      reasoning: input.reasoning ?? null,
      promptTokens: input.promptTokens ?? null,
      completionTokens: input.completionTokens ?? null,
      createdAt: now,
      expiresAt,
    }
    this.db
      .prepare(
        `INSERT INTO ocr_conversations (
          id, session_id, model, image_path, prompt, request_summary_json,
          response_text, reasoning, prompt_tokens, completion_tokens, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.sessionId,
        row.model,
        row.imagePath,
        row.prompt,
        row.requestSummaryJson,
        row.responseText,
        row.reasoning,
        row.promptTokens,
        row.completionTokens,
        row.createdAt,
        row.expiresAt,
      )
    log.debug({ id, model: row.model, ttlSeconds: input.ttlSeconds }, 'ocr conversation inserted')
    return row
  }

  get(id: string, nowMs = Date.now()): OcrConversationRecord | null {
    this.purgeExpired(nowMs)
    const raw = this.db
      .prepare(
        `SELECT id, session_id, model, image_path, prompt, request_summary_json,
                response_text, reasoning, prompt_tokens, completion_tokens, created_at, expires_at
         FROM ocr_conversations WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string
          session_id: string | null
          model: string
          image_path: string
          prompt: string
          request_summary_json: string
          response_text: string
          reasoning: string | null
          prompt_tokens: number | null
          completion_tokens: number | null
          created_at: number
          expires_at: number
        }
      | undefined
    const found = Boolean(raw)
    log.debug({ id, found }, 'ocr conversation get')
    if (!raw) return null
    return {
      id: raw.id,
      sessionId: raw.session_id,
      model: raw.model,
      imagePath: raw.image_path,
      prompt: raw.prompt,
      requestSummaryJson: raw.request_summary_json,
      responseText: raw.response_text,
      reasoning: raw.reasoning,
      promptTokens: raw.prompt_tokens,
      completionTokens: raw.completion_tokens,
      createdAt: raw.created_at,
      expiresAt: raw.expires_at,
    }
  }

  close(): void {
    this.db.close()
  }
}

const stores = new Map<string, OcrConversationStore>()

/** 按路径复用进程内 store（避免重复开库）。 */
export function getOcrConversationStore(sqlitePath: string): OcrConversationStore {
  const existing = stores.get(sqlitePath)
  if (existing) return existing
  const created = new OcrConversationStore(sqlitePath)
  stores.set(sqlitePath, created)
  return created
}

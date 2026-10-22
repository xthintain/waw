// local/history.ts — session JSONL store under configDir/sessions.
import { createReadStream } from 'node:fs'
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { parseSessionConfig } from '../config/session-config.js'
import type { SessionConfig } from '../config/session-config.js'
import type { StreamBlock } from '../agent/types.js'
import { llmUserText, type LlmMessage } from '@waw/llm-compat'

export interface SessionMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspaceRoot: string
  /**
   * How the conversation was configured (model, reasoning effort, chip order,
   * panes). It rides in the header line, so listing sessions gets every
   * conversation's configuration without reading the whole transcript.
   * Absent in files written before this existed.
   */
  config?: SessionConfig
}

export type SessionBlock = StreamBlock

export interface SessionFile {
  meta: SessionMeta
  messages: LlmMessage[]
  blocks: SessionBlock[]
}

export function newSessionId(): string {
  return randomUUID()
}

/** A session's list label: first line, trimmed, bounded, never empty. */
export function titleFrom(text: string): string {
  // First line only: the title rides in a one-row list entry, so an embedded
  // newline would fold the row and break the list's height.
  const first = text.split('\n').find((l) => l.trim()) ?? ''
  const t = first.trim().slice(0, 40)
  // A session with no usable text still needs a label to be selectable.
  return t || '(untitled)'
}

export function sessionsDir(configDir: string): string {
  return join(configDir, 'sessions')
}

/**
 * Read a header line back into a `SessionMeta`. Every field is validated: a
 * session file may come from an older build or be hand-edited, and a bad header
 * must never break listing or loading a conversation.
 */
function parseMeta(meta: SessionMeta, fallbackId: string): SessionMeta {
  const config = parseSessionConfig((meta as { config?: unknown }).config)
  return {
    id: typeof meta.id === 'string' && meta.id ? meta.id : fallbackId,
    title: typeof meta.title === 'string' ? meta.title : '',
    createdAt: typeof meta.createdAt === 'number' ? meta.createdAt : 0,
    updatedAt: typeof meta.updatedAt === 'number' ? meta.updatedAt : 0,
    workspaceRoot: typeof meta.workspaceRoot === 'string' ? meta.workspaceRoot : '',
    ...(config ? { config } : {}),
  }
}

function pathFor(configDir: string, id: string): string {
  return join(sessionsDir(configDir), `${id}.jsonl`)
}

function encodeLines(meta: SessionMeta, messages: LlmMessage[], blocks: SessionBlock[]): string {
  const lines = [
    JSON.stringify({ meta }),
    ...messages.map((m) => JSON.stringify({ m })),
    ...blocks.map((b) => JSON.stringify({ b })),
  ]
  return lines.join('\n')
}

/** Read only the first line (session header) — used for list/sync, never loads body. */
async function readFirstLine(filePath: string): Promise<string | null> {
  const stream = createReadStream(filePath, { encoding: 'utf8' })
  try {
    const rl = createInterface({ input: stream, crlfDelay: Infinity })
    for await (const line of rl) {
      rl.close()
      stream.destroy()
      return line
    }
    return null
  } catch {
    stream.destroy()
    return null
  }
}

/** Full rewrite of every line (each LLM round). */
export async function saveSession(configDir: string, session: SessionFile): Promise<void> {
  const dir = sessionsDir(configDir)
  await mkdir(dir, { recursive: true })
  await writeFile(
    pathFor(configDir, session.meta.id),
    encodeLines(session.meta, session.messages, session.blocks),
    'utf8',
  )
}

export async function listSessions(configDir: string): Promise<SessionMeta[]> {
  const dir = sessionsDir(configDir)
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  const metas: SessionMeta[] = []
  for (const name of entries) {
    if (!name.endsWith('.jsonl')) continue
    try {
      const first = await readFirstLine(join(dir, name))
      if (first === null || first === undefined) continue
      const parsed = JSON.parse(first) as { meta?: SessionMeta }
      if (parsed.meta) metas.push(parseMeta(parsed.meta, name.replace(/\.jsonl$/, '')))
    } catch {
      // skip corrupt files
    }
  }
  return metas.sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * Rebuild a readable transcript from stored messages.
 *
 * Older builds persisted only the LAST run's blocks while keeping the full
 * message history, so reopening such a session showed just that run. Messages
 * are the source of truth; this recovers the missing earlier turns. Tool cards
 * are paired by `tool_call_id`, and the model-authored `description` becomes the
 * card's intent when present.
 */
export function blocksFromMessages(messages: LlmMessage[], end = messages.length): StreamBlock[] {
  const blocks: StreamBlock[] = []
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>()
  for (let i = 0; i < Math.min(end, messages.length); i += 1) {
    const m = messages[i]
    if (!m) continue
    if (m.role === 'user') {
      const text = llmUserText(m.content).trim()
      if (text) blocks.push({ kind: 'user', text })
      continue
    }
    if (m.role === 'assistant') {
      const text = typeof m.content === 'string' ? m.content.trim() : ''
      if (text) blocks.push({ kind: 'text', text })
      for (const call of m.tool_calls ?? []) {
        if (!call.id) continue
        calls.set(call.id, {
          name: call.function?.name ?? 'tool',
          args: parseToolArgs(call.function?.arguments),
        })
      }
      continue
    }
    if (m.role === 'tool') {
      const info = calls.get(m.tool_call_id)
      const args = info?.args ?? {}
      const note =
        (typeof args.command === 'string' && args.command) ||
        (typeof args.path === 'string' && args.path) ||
        (typeof args.query === 'string' && args.query) ||
        undefined
      const intent = typeof args.description === 'string' ? args.description : undefined
      blocks.push({
        kind: 'tool',
        name: info?.name ?? 'tool',
        status: 'done',
        ...(note ? { note } : {}),
        ...(intent ? { intent } : {}),
        output: m.content,
      })
    }
  }
  return blocks
}

function parseToolArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * Fill in the turns a truncated block log is missing.
 *
 * Saved blocks start at a user turn (each run appends its own user block). Find
 * that turn in the message history, rebuild everything before it, and keep the
 * saved blocks verbatim so the most recent run keeps its durations and intents.
 */
export function repairedTranscript(messages: LlmMessage[], blocks: StreamBlock[]): StreamBlock[] {
  const messageUsers = messages.filter((m) => m.role === 'user').length
  const blockUsers = blocks.filter((b) => b.kind === 'user').length
  if (blockUsers >= messageUsers) return blocks
  if (blocks.length === 0) return blocksFromMessages(messages)

  const firstSavedUser = blocks.find((b) => b.kind === 'user')
  const target = firstSavedUser && 'text' in firstSavedUser ? firstSavedUser.text.trim() : undefined
  let boundary = -1
  if (target) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]
      if (m?.role === 'user' && llmUserText(m.content).trim() === target) {
        boundary = i
        break
      }
    }
  }
  if (boundary < 0) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'user') {
        boundary = i
        break
      }
    }
  }
  if (boundary <= 0) return blocks
  return [...blocksFromMessages(messages, boundary), ...blocks]
}

export async function loadSession(configDir: string, id: string): Promise<SessionFile | null> {
  let text: string
  try {
    text = await readFile(pathFor(configDir, id), 'utf8')
  } catch {
    return null
  }
  let meta: SessionMeta | null = null
  const messages: LlmMessage[] = []
  const blocks: SessionBlock[] = []
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const parsed = JSON.parse(line) as { meta?: SessionMeta; m?: LlmMessage; b?: SessionBlock }
      if (parsed.meta && !meta) meta = parsed.meta
      if (parsed.m) messages.push(parsed.m)
      if (parsed.b) blocks.push(parsed.b)
    } catch {
      // skip bad line
    }
  }
  return {
    meta: meta
      ? parseMeta(meta, id)
      : { id, title: '', createdAt: 0, updatedAt: 0, workspaceRoot: '' },
    messages,
    blocks,
  }
}

/** Remove the JSONL body for a session. Missing file is treated as success. */
export async function deleteSessionFile(configDir: string, id: string): Promise<void> {
  try {
    await unlink(pathFor(configDir, id))
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err ? (err as { code: string }).code : ''
    if (code !== 'ENOENT') throw err
  }
}

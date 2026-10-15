// local/history.ts — session JSONL store under configDir/sessions.
import { createReadStream } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { parseSessionConfig } from '../config/session-config.js'
import type { SessionConfig } from '../config/session-config.js'
import type { StreamBlock } from '../agent/types.js'
import type { LlmMessage } from '@waw/llm-compat'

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

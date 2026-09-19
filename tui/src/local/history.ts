// local/history.ts — session JSONL store under configDir/sessions.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { StreamBlock } from '../agent/types.js'
import type { LlmMessage } from '@waw/llm-compat'

export interface SessionMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspaceRoot: string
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

export function titleFrom(text: string): string {
  return text.trim().slice(0, 40)
}

export function sessionsDir(configDir: string): string {
  return join(configDir, 'sessions')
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
      const first = (await readFile(join(dir, name), 'utf8')).split('\n', 1)[0]
      if (first === undefined) continue
      const parsed = JSON.parse(first) as { meta?: SessionMeta }
      if (parsed.meta) metas.push(parsed.meta)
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
    meta: meta ?? { id, title: '', createdAt: 0, updatedAt: 0, workspaceRoot: '' },
    messages,
    blocks,
  }
}

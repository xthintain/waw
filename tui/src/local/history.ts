// local/history.ts — session JSONL store under configDir/sessions.
import { createReadStream } from 'node:fs'
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { parseSessionConfig } from '../config/session-config.js'
import type { SessionConfig } from '../config/session-config.js'
import type { StreamBlock } from '../agent/types.js'
import type { ParallelTask } from '../feed/parallel/types.js'
import { patchDiffOf } from '../agent/patch-diff.js'
import { createNotice, noticeMetaBlock } from '../agent/notice.js'
import { renameWithRetry } from './atomic-rename.js'
import { llmUserText, type LlmMessage } from '@waw/llm-compat'

/**
 * How the last run ended, as recorded in the session header.
 *
 * The transcript alone cannot say whether a turn finished: the runner's `close`
 * divider is streamed, not persisted, so a finished conversation and one killed
 * mid-answer look identical on disk. `resume` needs that distinction, and the
 * web agent keeps the same four states in its checkpoint.
 */
export interface SessionRunInfo {
  status: 'running' | 'awaiting_hitl' | 'interrupted' | 'done'
  /** The question a stopped run was waiting on, so a resume can ask it again. */
  hitl?: {
    id: string
    callId: string
    prompt: string
    kind?: 'shell_approval' | 'tool_approval' | 'ask_human' | 'present'
    shell?: { command: string; matchedRule: string }
  }
}

export interface SessionMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspaceRoot: string
  /**
   * Whether that root is a local path or a path on a remote host.
   *
   * Absent in files written before this existed (treated as local, which is
   * what every CLI session is). Without it the rebind on resume has to GUESS
   * from the path, and two Linux machines share enough path spellings that a
   * remote session could be adopted as local.
   */
  workspaceKind?: 'local' | 'remote'
  /**
   * How the conversation was configured (model, reasoning effort, chip order,
   * panes). It rides in the header line, so listing sessions gets every
   * conversation's configuration without reading the whole transcript.
   * Absent in files written before this existed.
   */
  config?: SessionConfig
  /** Where the last run stopped. Absent in files written before this existed. */
  run?: SessionRunInfo
  /** `parallel` marks a child session; absent means an ordinary conversation. */
  kind?: 'main' | 'parallel'
  /** The main conversation this child belongs to. */
  parentId?: string
  /** The child's structured record: status, summary, edits, conflicts. */
  parallel?: ParallelTask
}

export type SessionBlock = StreamBlock

export interface SessionFile {
  meta: SessionMeta
  messages: LlmMessage[]
  blocks: SessionBlock[]
  /**
   * Text a run had streamed but not yet committed into the turn.
   *
   * The runner holds body text until the round's tool-call set is known (so the
   * file-edit/compaction notes land before it), which meant a killed host lost
   * everything the model had written so far. The draft is that held text, kept
   * OUTSIDE `blocks` on purpose: a transcript must never contain unconfirmed
   * lines, and a client that reloads mid-run would otherwise draw the draft and
   * then the same text again when the turn commits.
   *
   * A run clears it on the turn's final save; only a crash leaves one behind,
   * and `recoverDraft` turns it into the answer-so-far when the session is next
   * opened.
   */
  draft?: string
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
 * One backwards page of a stored transcript.
 *
 * The desktop opens a conversation at its tail and walks backwards, so the
 * cursor is the index just past the page (`before = start` of the previous
 * response). `limit` is clamped to keep one request from re-reading a huge file
 * into its response.
 */
export interface BlockPage<T> {
  blocks: T[]
  start: number
  end: number
  total: number
  hasMore: boolean
  /** Cursor for the next (older) page; absent at the beginning of the file. */
  before?: number
}

export function pageBlocks<T>(blocks: T[], limit: number, before?: number): BlockPage<T> {
  const size = Number.isFinite(limit) ? Math.min(500, Math.max(1, Math.floor(limit))) : 100
  const total = blocks.length
  const end =
    typeof before === 'number' && Number.isFinite(before) && before > 0
      ? Math.min(total, Math.floor(before))
      : total
  const start = Math.max(0, end - size)
  return {
    blocks: blocks.slice(start, end),
    start,
    end,
    total,
    hasMore: start > 0,
    ...(start > 0 ? { before: start } : {}),
  }
}

function parseRunInfo(value: unknown): SessionRunInfo | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as { status?: unknown; hitl?: unknown }
  const status = raw.status
  if (
    status !== 'running' &&
    status !== 'awaiting_hitl' &&
    status !== 'interrupted' &&
    status !== 'done'
  ) {
    return undefined
  }
  const hitl = raw.hitl as
    | { id?: unknown; callId?: unknown; prompt?: unknown; kind?: unknown; shell?: unknown }
    | undefined
  if (
    hitl &&
    typeof hitl.id === 'string' &&
    typeof hitl.callId === 'string' &&
    typeof hitl.prompt === 'string'
  ) {
    const kind =
      hitl.kind === 'shell_approval' ||
      hitl.kind === 'tool_approval' ||
      hitl.kind === 'ask_human' ||
      hitl.kind === 'present'
        ? hitl.kind
        : undefined
    const rawShell = hitl.shell as { command?: unknown; matchedRule?: unknown } | undefined
    const shell =
      rawShell &&
      typeof rawShell === 'object' &&
      typeof rawShell.command === 'string' &&
      typeof rawShell.matchedRule === 'string'
        ? { command: rawShell.command, matchedRule: rawShell.matchedRule }
        : undefined
    return {
      status,
      hitl: {
        id: hitl.id,
        callId: hitl.callId,
        prompt: hitl.prompt,
        ...(kind ? { kind } : {}),
        ...(shell ? { shell } : {}),
      },
    }
  }
  return { status }
}

/**
 * Read a header line back into a `SessionMeta`. Every field is validated: a
 * session file may come from an older build or be hand-edited, and a bad header
 * must never break listing or loading a conversation.
 */
function parseMeta(meta: SessionMeta, fallbackId: string): SessionMeta {
  const config = parseSessionConfig((meta as { config?: unknown }).config)
  const run = parseRunInfo((meta as { run?: unknown }).run)
  return {
    id: typeof meta.id === 'string' && meta.id ? meta.id : fallbackId,
    title: typeof meta.title === 'string' ? meta.title : '',
    createdAt: typeof meta.createdAt === 'number' ? meta.createdAt : 0,
    updatedAt: typeof meta.updatedAt === 'number' ? meta.updatedAt : 0,
    workspaceRoot: typeof meta.workspaceRoot === 'string' ? meta.workspaceRoot : '',
    ...(meta.workspaceKind === 'local' || meta.workspaceKind === 'remote'
      ? { workspaceKind: meta.workspaceKind }
      : {}),
    ...(meta.kind === 'parallel' || meta.kind === 'main' ? { kind: meta.kind } : {}),
    ...(typeof meta.parentId === 'string' && meta.parentId ? { parentId: meta.parentId } : {}),
    ...(meta.parallel && typeof meta.parallel === 'object'
      ? { parallel: meta.parallel as ParallelTask }
      : {}),
    ...(config ? { config } : {}),
    ...(run ? { run } : {}),
  }
}

function pathFor(configDir: string, id: string): string {
  return join(sessionsDir(configDir), `${id}.jsonl`)
}

function encodeLines(
  meta: SessionMeta,
  messages: LlmMessage[],
  blocks: SessionBlock[],
  draft?: string,
): string {
  const lines = [
    JSON.stringify({ meta }),
    ...messages.map((m) => JSON.stringify({ m })),
    ...blocks.map((b) => JSON.stringify({ b })),
    // Last line, never in the header: `listSessions` reads only the first line,
    // and a draft can be as long as an answer.
    ...(draft?.trim() ? [JSON.stringify({ draft })] : []),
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

/** Full rewrite of every line (each LLM round).
 *
 * Written to a sibling temp file and renamed into place. The transcript is
 * rewritten whole every round, so a `writeFile` straight onto it left a window
 * where a reader (resume, list/sync in another feed) — or a crash — saw a
 * truncated session. `rename` within a directory is atomic, and the `.tmp`
 * suffix keeps the half-written file out of `listSessions` (which only takes
 * `*.jsonl`).
 */
export async function saveSession(configDir: string, session: SessionFile): Promise<void> {
  const dir = sessionsDir(configDir)
  await mkdir(dir, { recursive: true })
  const target = pathFor(configDir, session.meta.id)
  const tmp = `${target}.tmp`
  await writeFile(
    tmp,
    encodeLines(session.meta, session.messages, session.blocks, session.draft),
    'utf8',
  )
  await renameWithRetry(tmp, target)
}

/**
 * Mark runs a dead process left "running" as interrupted.
 *
 * The final write of a run records how it ended, but a crash or a kill
 * mid-turn never reaches it. At startup no run is live, so `running` (or
 * `awaiting_hitl`) in a stored header is always stale — and `resume` reads it
 * to decide whether there is a turn to continue. The question itself is kept,
 * so an interrupted HITL can still be re-asked; only the status changes.
 *
 * Open tool cards are closed too: a `run` block persisted without its result
 * would otherwise come back as a tool that is still running. A draft (the text
 * a killed run had streamed but not committed) is promoted to the answer so far
 * — see `recoverDraft`.
 *
 * CALL ONLY after this process owns the host port: a second host repairing
 * while the first one runs would overwrite a live run's state.
 */
export interface RepairedRun {
  sessionId: string
  /** What the header said before the repair. `running` died mid-turn. */
  status: 'running' | 'awaiting_hitl'
}

export async function repairStaleRuns(configDir: string): Promise<RepairedRun[]> {
  const repaired: RepairedRun[] = []
  for (const meta of await listSessions(configDir)) {
    const status = meta.run?.status
    const staleRun = status === 'running' || status === 'awaiting_hitl'
    const loaded = await loadSession(configDir, meta.id).catch(() => null)
    if (!loaded) continue
    // An open tool block is stale by the same argument whether or not the header
    // recorded a run: older files (and a header written before the first
    // checkpoint of a turn) can carry one with no `run` record at all, and a
    // client would render it as a tool that is still running.
    const hasOpenTool = loaded.blocks.some(
      (block) => block.kind === 'tool' && block.status === 'run',
    )
    if (!staleRun && !hasOpenTool && !loaded.draft?.trim()) continue
    // The draft is the answer-so-far. Promote it before the header rewrite, so
    // the file that gets saved no longer carries it.
    const file = recoverDraft(loaded)
    // Only a stale STATUS is rewritten. A header that genuinely recorded `done`
    // keeps it, so `resume` still knows the turn finished.
    const run: SessionRunInfo | undefined =
      file.meta.run && staleRun ? { ...file.meta.run, status: 'interrupted' } : file.meta.run
    const blocks = file.blocks.map((block) => {
      if (block.kind !== 'tool' || block.status !== 'run') return block
      const marker = '(宿主重启，此工具未记录结果)'
      return {
        ...block,
        status: 'err' as const,
        output: block.output?.trim() ? `${block.output}\n\n${marker}` : marker,
      }
    })
    await saveSession(configDir, {
      ...file,
      meta: { ...file.meta, ...(run ? { run } : {}) },
      blocks,
    })
    // Only a run the CRASH left behind is a resume candidate. A header that
    // already said `interrupted` was a deliberate stop (the user's or a
    // previous repair) and must not be restarted by the next boot.
    if (status === 'running' || status === 'awaiting_hitl') {
      repaired.push({ sessionId: meta.id, status })
    }
  }
  return repaired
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
      const diffInfo = patchDiffOf(info?.name ?? 'tool', args)
      blocks.push({
        kind: 'tool',
        name: info?.name ?? 'tool',
        status: 'done',
        ...(note ? { note } : {}),
        ...(intent ? { intent } : {}),
        ...diffInfo,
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
 * Turn a crashed run's draft into the answer so far.
 *
 * The runner holds body text out of `blocks` until the round's tool-call set is
 * known (see `SessionFile.draft`), so a kill mid-answer left the conversation
 * with the user's turn and nothing else. Promoting the draft appends the text to
 * the transcript AND to the model's history: the web agent does the same with
 * its `partialAssistantText`, so a continued turn builds on what was written
 * instead of starting the answer again.
 *
 * The note after the text says where it ends: the transcript is otherwise
 * indistinguishable from a finished answer. A session without a draft comes back
 * untouched, so this is safe on every load path; `repairStaleRuns` saves the
 * result (which is what clears the draft), while `session()` only serves the
 * promoted view.
 */
export function recoverDraft(file: SessionFile): SessionFile {
  const text = file.draft?.trim()
  if (!text) return file.draft === undefined ? file : { ...file, draft: undefined }
  const note: SessionBlock = noticeMetaBlock(
    createNotice({
      kind: 'host-restart',
      severity: 'info',
      title: '宿主中断',
      data: { error: '(宿主中断：以上为已生成的部分回答)', source: 'desktop' },
    }),
    '(宿主中断：以上为已生成的部分回答)',
  )
  return {
    ...file,
    messages: [...file.messages, { role: 'assistant', content: text }],
    blocks: [...file.blocks, { kind: 'text', text }, note],
    draft: undefined,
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
  let draft: string | undefined
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const parsed = JSON.parse(line) as {
        meta?: SessionMeta
        m?: LlmMessage
        b?: SessionBlock
        draft?: string
      }
      if (parsed.meta && !meta) meta = parsed.meta
      if (parsed.m) messages.push(parsed.m)
      if (parsed.b) blocks.push(parsed.b)
      // Last write wins: a file holds at most one in-flight draft.
      if (typeof parsed.draft === 'string') draft = parsed.draft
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
    ...(draft ? { draft } : {}),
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

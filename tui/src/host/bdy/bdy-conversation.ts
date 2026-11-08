// The conversation half of a timeline node.
//
// A node stores two things: a files manifest and this blob. The shape is the
// TUI's own (`source: 'tui'`) so the web agent's blobs — `llmMessages` +
// `uiMessages` + `checkpoint` — are recognised as FOREIGN rather than
// half-parsed: the files still restore, but the web transcript depends on
// services the desktop does not run, so the node opens an empty conversation
// instead of pretending to continue one.
import type { LlmMessage } from '@waw/llm-compat'
import type { SessionFile, SessionRunInfo } from '../../local/history.js'
import type { StreamBlock } from '../../agent/types.js'

/**
 * A frame is capped at 16 MiB and an oversized RESPONSE is dropped by Go with
 * no error, so the blob is held well under it — the request carries the blob
 * plus the manifest and the rest of the node, and the restore response carries
 * it back. Eight MiB leaves room on both sides; a bigger conversation is
 * refused with advice to compact instead of failing as a silent timeout.
 */
export const MAX_BLOB_BYTES = 8 << 20

export type TuiConversation = {
  version: 1
  source: 'tui'
  /** Provenance only. The canonical id of a node's conversation is the side
   * file (`tree-sessions.json`); this says which conversation was copied. */
  sessionId: string
  title: string
  createdAt: number
  workspaceRoot: string
  llmMessages: LlmMessage[]
  blocks: StreamBlock[]
  /** No `run`: a stored turn is never resumed, and replaying a stale
   * `running` status would make the restored conversation look unfinished. */
}

export type ConversationSource = {
  sessionId: string
  title: string
  createdAt: number
  workspaceRoot: string
  messages: LlmMessage[]
  blocks: StreamBlock[]
}

export type ParsedConversation =
  { kind: 'tui'; conversation: TuiConversation } | { kind: 'foreign' } | { kind: 'none' }

/** Build the blob, refusing one that could not survive the RPC frame. */
export function encodeConversation(source: ConversationSource): TuiConversation {
  const blob: TuiConversation = {
    version: 1,
    source: 'tui',
    sessionId: source.sessionId,
    title: source.title,
    createdAt: source.createdAt,
    workspaceRoot: source.workspaceRoot,
    llmMessages: source.messages,
    blocks: source.blocks,
  }
  const bytes = Buffer.byteLength(JSON.stringify(blob), 'utf8')
  if (bytes > MAX_BLOB_BYTES) {
    const mb = (bytes / (1 << 20)).toFixed(1)
    throw new Error(
      `这段对话有 ${mb} MiB，超过快照上限 8 MiB；先压缩会话（/compact）或另开会话再快照`,
    )
  }
  return blob
}

/**
 * Read a node's conversation object.
 *
 * `none` (absent, malformed) and `foreign` (another app wrote it) both mean
 * "restore the files, start a fresh conversation"; the distinction only
 * decides whether the UI can say why.
 */
export function parseConversation(value: unknown): ParsedConversation {
  if (!value || typeof value !== 'object') return { kind: 'none' }
  const record = value as Record<string, unknown>
  if (record['source'] !== 'tui') {
    const looksWeb =
      Array.isArray(record['llmMessages']) &&
      (Array.isArray(record['uiMessages']) || 'checkpoint' in record)
    return looksWeb ? { kind: 'foreign' } : { kind: 'none' }
  }
  if (
    record['version'] !== 1 ||
    Array.isArray(record['llmMessages']) === false ||
    Array.isArray(record['blocks']) === false
  ) {
    return { kind: 'none' }
  }
  return {
    kind: 'tui',
    conversation: {
      version: 1,
      source: 'tui',
      sessionId: typeof record['sessionId'] === 'string' ? record['sessionId'] : '',
      title: typeof record['title'] === 'string' ? record['title'] : '',
      createdAt: typeof record['createdAt'] === 'number' ? record['createdAt'] : Date.now(),
      workspaceRoot: typeof record['workspaceRoot'] === 'string' ? record['workspaceRoot'] : '',
      llmMessages: record['llmMessages'] as LlmMessage[],
      blocks: record['blocks'] as StreamBlock[],
    },
  }
}

/** The session file a restore writes for a node's conversation. */
export function conversationSessionFile(
  conversation: TuiConversation,
  opts: { id: string; workspaceRoot: string; title?: string },
): SessionFile {
  const now = Date.now()
  const run: SessionRunInfo = { status: 'done' }
  return {
    meta: {
      id: opts.id,
      title: opts.title?.trim() || conversation.title.trim() || '回溯的对话',
      createdAt: conversation.createdAt || now,
      updatedAt: now,
      workspaceRoot: opts.workspaceRoot,
      run,
    },
    messages: conversation.llmMessages,
    blocks: conversation.blocks,
  }
}

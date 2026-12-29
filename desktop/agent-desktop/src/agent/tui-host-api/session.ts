// TUI host API — conversation turns, attachments, history and run state.
import type {
  TuiCompactResult,
  TuiContextStats,
  TuiRunTarget,
  TuiSessionRunState,
  TuiStoredAttachment,
  TuiStreamBlock,
} from '../tui-types'
import { getTuiHostBase, hostAuthHeaders, post, timeoutSignal } from '../tui-host-transport'

/** Resolved per call: the shell may move the port after the first probe. */
const base = (): string => getTuiHostBase()

export async function tuiRun(
  prompt: string,
  attachmentIds: string[] = [],
  sessionId?: string,
  target?: TuiRunTarget,
  /** The transcript line for an expanded slash command (the host stores it). */
  display?: string,
): Promise<{ ok: boolean; id?: string; message?: string; busy?: boolean }> {
  const r = await post<{ ok: boolean; id?: string; message?: string; code?: string }>('/run', {
    prompt,
    ...(display ? { display } : {}),
    // ALWAYS name the conversation. Without it the host targets whatever session
    // is active in its process, so a send from one chat could land in another.
    ...(sessionId ? { sessionId } : {}),
    ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    // The endpoint travels WITH the run: `/llm` is process-wide and another
    // client can move it between this client's push and this request.
    ...target,
  })
  return {
    ok: r.ok,
    id: typeof r.id === 'string' ? r.id : undefined,
    message: r.message,
    busy: r.code === 'busy',
  }
}

/**
 * One request, one file: the host has no object store, so it takes the bytes
 * directly and answers with the content-addressed record (SHA-256 id).
 */
export async function tuiUploadAttachment(
  file: Blob,
  filename: string,
): Promise<{
  ok: boolean
  attachment?: TuiStoredAttachment
  /** Host error code (`bad_type`, `too_large`, …) — the UI turns it into a sentence. */
  code?: string
  message?: string
}> {
  try {
    const res = await fetch(`${base()}/attachments?filename=${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
    const data = (await res.json()) as {
      ok?: boolean
      attachment?: TuiStoredAttachment
      code?: string
      message?: string
    }
    return {
      ok: Boolean(data.ok ?? res.ok),
      attachment: data.attachment,
      code: data.code,
      message: data.message ?? (res.ok ? undefined : res.statusText),
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** Re-run the last user turn; the host aborts any run in flight first. */
export async function tuiRegenerate(
  sessionId?: string,
  target?: TuiRunTarget,
): Promise<{ ok: boolean; id?: string; message?: string }> {
  const r = await post<{ ok: boolean; id?: string; message?: string }>('/regenerate', {
    ...(sessionId ? { sessionId } : {}),
    ...target,
  })
  return { ok: r.ok, id: typeof r.id === 'string' ? r.id : undefined, message: r.message }
}

/**
 * Truncate the host transcript at a user turn (counted from the end) and re-run
 * with a new prompt. Preserves HTTP `status` so callers can distinguish route
 * absence (404) from validation or runtime failures.
 */
export async function tuiEditAndResend(
  sessionId: string,
  opts: {
    prompt: string
    userTurnFromEnd: number
    attachmentIds?: string[]
    target?: TuiRunTarget
  },
): Promise<{ ok: boolean; id?: string; message?: string; status?: number }> {
  try {
    const res = await fetch(`${base()}/edit-resend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...hostAuthHeaders() },
      body: JSON.stringify({
        sessionId,
        prompt: opts.prompt,
        userTurnFromEnd: opts.userTurnFromEnd,
        ...(opts.attachmentIds?.length ? { attachmentIds: opts.attachmentIds } : {}),
        ...opts.target,
      }),
      signal: timeoutSignal(30_000),
    })
    let data: { ok?: boolean; id?: string; message?: string } = {}
    try {
      data = (await res.json()) as { ok?: boolean; id?: string; message?: string }
    } catch {
      return {
        ok: res.ok,
        status: res.status,
        message: res.ok ? undefined : res.statusText,
      }
    }
    return {
      ok: Boolean(data.ok ?? res.ok),
      status: res.status,
      id: typeof data.id === 'string' ? data.id : undefined,
      message: data.message ?? (res.ok ? undefined : res.statusText),
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export type TuiHistoryPage = {
  blocks: TuiStreamBlock[]
  start: number
  end: number
  total: number
  hasMore: boolean
  before?: number
}

/** Backwards pagination over one stored transcript (web's "load older"). */
/**
 * Read a conversation's stored state WITHOUT adopting it as the host's active
 * session.
 *
 * `POST /resume` exists and does more (it flips `activeId`, restores the
 * checkpoint and the context stats), but calling it for a chat the user merely
 * typed into would swap the host's active conversation out from under a turn
 * running elsewhere. This peek answers the two things the composer needs —
 * "does this conversation exist on disk, and how full is its context" — from
 * disk only.
 */
export async function tuiResumePeek(id: string): Promise<{ ok: boolean; contextStats: null }> {
  try {
    const res = await fetch(`${base()}/sessions/history?id=${encodeURIComponent(id)}&limit=1`, {
      cache: 'no-store',
    })
    if (!res.ok) return { ok: false, contextStats: null }
    const data = (await res.json()) as { ok?: boolean }
    return { ok: Boolean(data.ok), contextStats: null }
  } catch {
    return { ok: false, contextStats: null }
  }
}

export async function tuiFetchHistory(
  id: string,
  opts?: { limit?: number; before?: number },
): Promise<TuiHistoryPage | null> {
  const query = new URLSearchParams({ id })
  if (opts?.limit) query.set('limit', String(opts.limit))
  if (opts?.before != null) query.set('before', String(opts.before))
  try {
    const res = await fetch(`${base()}/sessions/history?${query.toString()}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean } & Partial<TuiHistoryPage>
    if (!data.ok || !Array.isArray(data.blocks)) return null
    return {
      blocks: data.blocks,
      start: data.start ?? 0,
      end: data.end ?? 0,
      total: data.total ?? 0,
      hasMore: Boolean(data.hasMore),
      ...(data.before != null ? { before: data.before } : {}),
    }
  } catch {
    return null
  }
}
export async function tuiQueue(
  text: string,
  sessionId?: string,
  attachmentIds: string[] = [],
): Promise<boolean> {
  const r = await post('/queue', {
    text,
    ...(sessionId ? { sessionId } : {}),
    // Same field `/run` uses: the host resolves them from its attachment store,
    // so a queued screenshot reaches the model instead of vanishing.
    ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
  })
  return r.ok
}
export async function tuiRespond(id: string, answer: string, sessionId?: string): Promise<boolean> {
  // Name the conversation: the host resolves "who owns this question" by id
  // first, but the session is the unambiguous answer, and without it the reply
  // used to be filed under whichever chat happened to be in front.
  const r = await post('/respond', { id, answer, ...(sessionId ? { sessionId } : {}) })
  return r.ok
}

export async function tuiCancel(sessionId?: string): Promise<boolean> {
  const r = await post('/cancel', sessionId ? { sessionId } : {})
  return r.ok
}

export async function tuiNewSession(opts?: {
  projectId?: string
  title?: string
}): Promise<{ ok: boolean; id?: string }> {
  const r = await post<{ ok: boolean; id?: string }>('/new-session', {
    projectId: opts?.projectId,
    title: opts?.title,
  })
  return { ok: r.ok, id: typeof r.id === 'string' ? r.id : undefined }
}

export async function tuiCompact(): Promise<TuiCompactResult> {
  return post<TuiCompactResult>('/compact')
}
export async function tuiResume(id: string): Promise<{
  ok: boolean
  title?: string
  blocks?: TuiStreamBlock[]
  contextStats?: TuiContextStats
  /** The unfinished turn the host still holds for this conversation. */
  run?: TuiSessionRunState
  message?: string
}> {
  return post<{
    ok: boolean
    title?: string
    blocks?: TuiStreamBlock[]
    contextStats?: TuiContextStats
    run?: TuiSessionRunState
  }>('/resume', { id })
}

/**
 * Ask what the host is doing with a conversation right now.
 *
 * The SSE stream only carries changes from the moment it connected, so a client
 * that (re)joins mid-run — the desktop was restarted, or the stream dropped —
 * has to ask, exactly as the web agent's `sync` does. `null` means the host
 * holds no unfinished turn; `undefined` means the host could not be asked — a
 * caller must not settle a live run on "no answer".
 */
export async function tuiFetchRunState(
  sessionId: string,
): Promise<TuiSessionRunState | null | undefined> {
  try {
    const res = await fetch(`${base()}/run-state?sessionId=${encodeURIComponent(sessionId)}`, {
      cache: 'no-store',
    })
    if (!res.ok) return undefined
    const data = (await res.json()) as { run?: TuiSessionRunState | null }
    return data.run ?? null
  } catch {
    return undefined
  }
}

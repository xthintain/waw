/**
 * Suggestions on disk: `.waw/suggestions/<sessionId>.json`.
 *
 * One file per conversation, next to `.waw/plans`, `.waw/goals` and
 * `.waw/reports`, for the same reason: the choices belong to the last turn and
 * outlive a webview reload. The desktop reconnects with `after=-1` (no frame
 * replay) and gets this file through the connect-time snapshot instead.
 *
 * Whole-file tmp+rename: a new turn replaces the options, it never appends.
 */
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from '../local/atomic-rename.js'
import { normalizeSuggestOptions, type Suggestion } from './types.js'

export const SUGGESTIONS_DIR = '.waw/suggestions'

/** Same rule as plans/reports: a UUID, or `current` outside a run. */
export function sessionKey(id?: string): string {
  return id && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : 'current'
}

export function suggestionFile(workspaceRoot: string, sessionId?: string): string {
  return join(workspaceRoot, SUGGESTIONS_DIR, `${sessionKey(sessionId)}.json`)
}

interface SuggestionFileBody {
  version: 1
  sessionId: string
  prompt?: string
  options: unknown
  updatedAt: number
}

function readBody(text: string): Suggestion | null {
  try {
    const body = JSON.parse(text) as Partial<SuggestionFileBody>
    const sessionId = sessionKey(typeof body.sessionId === 'string' ? body.sessionId : undefined)
    const options = normalizeSuggestOptions(body.options)
    if (options.length < 2 || typeof body.updatedAt !== 'number') return null
    return {
      sessionId,
      options,
      updatedAt: body.updatedAt,
      ...(typeof body.prompt === 'string' && body.prompt.trim()
        ? { prompt: body.prompt.trim() }
        : {}),
    }
  } catch {
    // A half-written or foreign file is not a suggestion; no chips is honest.
    return null
  }
}

export async function readSuggestion(
  workspaceRoot: string,
  sessionId?: string,
): Promise<Suggestion | null> {
  try {
    return readBody(await readFile(suggestionFile(workspaceRoot, sessionId), 'utf8'))
  } catch {
    return null
  }
}

export async function writeSuggestion(
  workspaceRoot: string,
  suggestion: Suggestion,
): Promise<void> {
  const file = suggestionFile(workspaceRoot, suggestion.sessionId)
  await mkdir(join(file, '..'), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  const body: SuggestionFileBody = {
    version: 1,
    sessionId: sessionKey(suggestion.sessionId),
    ...(suggestion.prompt ? { prompt: suggestion.prompt } : {}),
    options: suggestion.options,
    updatedAt: suggestion.updatedAt,
  }
  await writeFile(tmp, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
  await renameWithRetry(tmp, file)
}

export async function removeSuggestion(workspaceRoot: string, sessionId?: string): Promise<void> {
  try {
    await unlink(suggestionFile(workspaceRoot, sessionId))
  } catch {
    /* no file is the normal case */
  }
}

/**
 * Every persisted conversation's suggestion, for the connect-time snapshot.
 *
 * The filename is the session key — the body repeats it, but the name is what
 * lets a client bind the rows without trusting a field it did not write.
 */
export async function listSuggestions(
  workspaceRoot: string,
): Promise<Array<{ sessionId: string; suggestion: Suggestion }>> {
  let files: string[]
  try {
    files = await readdir(join(workspaceRoot, SUGGESTIONS_DIR))
  } catch {
    return []
  }
  const out: Array<{ sessionId: string; suggestion: Suggestion }> = []
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const sessionId = file.slice(0, -'.json'.length)
    const suggestion = await readSuggestion(workspaceRoot, sessionId)
    if (suggestion) out.push({ sessionId, suggestion })
  }
  return out
}

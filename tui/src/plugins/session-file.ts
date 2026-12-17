/**
 * Per-session JSON files under `<workspace>/.waw/<dir>/<sessionId>.json`.
 *
 * Plan and goal used to share one store module, so neither could change its
 * file layout without dragging the other along. The layout and the durability
 * rules are genuinely common, though: one file per conversation, written through
 * a temp file and renamed, and an unreadable file quarantined rather than
 * silently overwritten. Those three things live here; the schemas live with
 * their own domain.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from '../local/atomic-rename.js'
import { resolvePathAgainstRoots } from '../agent/tools/resolve-path.js'

const SAFE_STATE_DIR = /^[a-zA-Z0-9._-]+$/
const WIN_RESERVED_DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/

/**
 * Session ids are UUIDs; fall back to 'current' when a handler is invoked
 * outside a run (tests, a slash command) or the id is not path-safe.
 */
export function sessionKey(id?: string): string {
  return id && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : 'current'
}

/** The state directory name must be one safe segment (no traversal/Win32 alias). */
function assertSafeStateDir(dir: string): void {
  const unsafe =
    !dir ||
    dir === '.' ||
    dir === '..' ||
    !SAFE_STATE_DIR.test(dir) ||
    dir.endsWith('.') ||
    WIN_RESERVED_DEVICE.test(dir.split('.')[0]!.toUpperCase())
  if (unsafe) throw new Error(`非法的会话状态目录：${dir}`)
}

/** `.waw/<dir>/<sessionKey>.json` — the one file a session's state lives in. */
export function sessionFilePath(workspaceRoot: string, dir: string, id?: string): string {
  assertSafeStateDir(dir)
  const relativePath = `.waw/${dir}/${sessionKey(id)}.json`
  const fenced = resolvePathAgainstRoots(workspaceRoot, relativePath)
  if (!fenced.ok) throw new Error(`非法的会话状态路径：${fenced.reason}`)
  return fenced.path
}

/**
 * Read and parse a JSON file, quarantining one we cannot parse.
 *
 * A missing file is normal (this session has no plan/goal yet). A file that
 * exists but does not parse is evidence — a crash mid-write, a hand edit, or a
 * file from another program — and returning `null` alone made the state silently
 * vanish while the next write erased the only copy. Renaming it beside the
 * original keeps that evidence and lets the session continue with "no state".
 */
export async function readJsonQuarantining<T>(file: string): Promise<T | null> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return null
  }
  try {
    return JSON.parse(text) as T
  } catch {
    await renameWithRetry(file, `${file}.corrupt-${Date.now()}`).catch(() => {
      /* quarantine is best-effort; never fail the read because of it */
    })
    return null
  }
}

/** Write through a sibling temp file, so a reader never sees a half file. */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(join(file, '..'), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await renameWithRetry(tmp, file)
}

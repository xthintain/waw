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
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { renameWithRetry } from '../local/atomic-rename.js'
import { resolvePathAgainstRoots } from '../agent/tools/resolve-path.js'

const SAFE_STATE_DIR = /^[a-zA-Z0-9._-]+$/
const WIN_RESERVED_DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/
const TRANSIENT_LOCK_CODES = new Set(['EACCES', 'EPERM', 'EBUSY'])
const DEFAULT_LOCK_TIMEOUT_MS = 10_000
const DEFAULT_STALE_LOCK_MS = 30_000
const LOCK_RETRY_MIN_MS = 10
const LOCK_RETRY_MAX_MS = 40
let tempSeq = 0

export interface LockFileOptions {
  timeoutMs?: number
  staleMs?: number
}

export interface ReadJsonQuarantiningOptions {
  lockPath?: string
  locked?: boolean
}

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

/** `.waw/<dir>/<sessionKey>.lock` — cross-process lockfile paired with `sessionFilePath`. */
export function sessionLockPath(workspaceRoot: string, dir: string, id?: string): string {
  assertSafeStateDir(dir)
  const relativePath = `.waw/${dir}/${sessionKey(id)}.lock`
  const fenced = resolvePathAgainstRoots(workspaceRoot, relativePath)
  if (!fenced.ok) throw new Error(`非法的会话锁路径：${fenced.reason}`)
  return fenced.path
}

async function assertNotSymlinkTarget(file: string): Promise<void> {
  try {
    const st = await lstat(file)
    if (st.isSymbolicLink()) throw new Error(`拒绝通过符号链接写入：${file}`)
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return
    throw err
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Acquire a cross-process lockfile via exclusive create (`O_CREAT | O_EXCL`),
 * write metadata and close the handle immediately (critical on Windows so
 * stale-lock eviction can unlink without hitting an open-handle sharing error).
 */
export async function withLockFile<T>(
  lockPath: string,
  fn: () => Promise<T>,
  opts: LockFileOptions = {},
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
  const staleMs = opts.staleMs ?? DEFAULT_STALE_LOCK_MS
  const deadline = performance.now() + timeoutMs
  const token = `${process.pid}:${Date.now()}:${randomUUID()}`
  await mkdir(dirname(lockPath), { recursive: true })

  for (;;) {
    try {
      const handle = await open(lockPath, 'wx')
      try {
        await handle.writeFile(
          `${JSON.stringify({ pid: process.pid, createdAt: Date.now(), token })}\n`,
          'utf8',
        )
      } catch (err) {
        await handle.close().catch(() => {})
        await unlink(lockPath).catch(() => {})
        throw err
      }
      await handle.close()
      break
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (code !== 'EEXIST' && !(code && TRANSIENT_LOCK_CODES.has(code))) throw err

      let evicted = false
      if (code === 'EEXIST') {
        try {
          const st = await lstat(lockPath)
          if (st.isSymbolicLink()) throw new Error(`拒绝使用符号链接锁文件：${lockPath}`)
          if (Date.now() - st.mtimeMs > staleMs) {
            const evictPath = `${lockPath}.evict.${process.pid}.${randomUUID()}`
            try {
              await rename(lockPath, evictPath)
              await unlink(evictPath).catch(() => {})
              evicted = true
            } catch (renameErr) {
              const rCode = (renameErr as NodeJS.ErrnoException | null)?.code
              if (rCode === 'ENOENT') {
                evicted = true
              } else if (!rCode || !TRANSIENT_LOCK_CODES.has(rCode)) {
                throw renameErr
              }
            }
          }
        } catch (statErr) {
          const sCode = (statErr as NodeJS.ErrnoException | null)?.code
          if (sCode === 'ENOENT') {
            evicted = true
          } else if (!sCode || !TRANSIENT_LOCK_CODES.has(sCode)) {
            throw statErr
          }
        }
      }

      if (performance.now() >= deadline) {
        throw new Error(`获取锁超时（${timeoutMs}ms）：${lockPath}`)
      }
      if (evicted) continue
      const remaining = Math.max(0, deadline - performance.now())
      const delayMs = Math.min(
        remaining,
        LOCK_RETRY_MIN_MS + Math.floor(Math.random() * (LOCK_RETRY_MAX_MS - LOCK_RETRY_MIN_MS + 1)),
      )
      if (delayMs > 0) await sleep(delayMs)
    }
  }

  try {
    return await fn()
  } finally {
    try {
      const raw = await readFile(lockPath, 'utf8')
      const parsed = JSON.parse(raw) as { token?: unknown }
      if (parsed?.token === token) {
        await unlink(lockPath).catch(() => {})
      }
    } catch {
      /* lockfile missing, unreadable, or already replaced — never unlink another holder */
    }
  }
}

/**
 * Read and parse a JSON file, quarantining one we cannot parse.
 *
 * A missing file is normal (this session has no plan/goal yet). A file that
 * exists but does not parse is evidence — a crash mid-write, a hand edit, or a
 * file from another program — and returning `null` alone made the state silently
 * vanish while the next write erased the only copy. Renaming it beside the
 * original keeps that evidence and lets the session continue with "no state".
 *
 * When `opts.lockPath` is given and `opts.locked` is not `true`, a parse
 * failure acquires the lock, re-reads, and quarantines only if still corrupt
 * inside the lock.
 */
export async function readJsonQuarantining<T>(
  file: string,
  opts?: ReadJsonQuarantiningOptions,
): Promise<T | null> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return null
  }
  try {
    return JSON.parse(text) as T
  } catch {
    if (opts?.locked === true || !opts?.lockPath) {
      await renameWithRetry(file, `${file}.corrupt-${Date.now()}`).catch(() => {
        /* quarantine is best-effort; never fail the read because of it */
      })
      return null
    }
    try {
      return await withLockFile(opts.lockPath, async () => {
        let reread: string
        try {
          reread = await readFile(file, 'utf8')
        } catch {
          return null
        }
        try {
          return JSON.parse(reread) as T
        } catch {
          await renameWithRetry(file, `${file}.corrupt-${Date.now()}`).catch(() => {
            /* quarantine is best-effort; never fail the read because of it */
          })
          return null
        }
      })
    } catch {
      return null
    }
  }
}

/** Write through a unique sibling temp file, so a reader never sees a half file. */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await assertNotSymlinkTarget(file)
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${tempSeq++}.tmp`
  let created = false
  try {
    const handle = await open(tmp, 'wx')
    created = true
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
    } finally {
      await handle.close()
    }
    await assertNotSymlinkTarget(file)
    await renameWithRetry(tmp, file)
  } catch (err) {
    if (created) await unlink(tmp).catch(() => {})
    throw err
  }
}

// Crash-safe restore journal for the desktop timeline.
//
// Two stores move together: the node's files (bdy-core's native transaction)
// and its conversation (a session JSONL). This journal is the third record that
// says which half has landed, so a host killed between the two can finish or
// undo the pair instead of leaving files from one node and a transcript from
// another.
//
// The filename is deliberately NOT the web agent's `agent-restore-saga.json`:
// the web controller parses that file and throws on a shape it does not know,
// so sharing it would break every web restore until someone deleted it. The two
// apps also refuse to drive one root at the same time (one would overwrite the
// other's `.bdynd` refs).
import { existsSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from '../../local/atomic-rename.js'
import type { SessionFile } from '../../local/history.js'

export const TUI_SAGA_FILE = 'tui-restore-saga.json'
export const WEB_SAGA_FILE = 'agent-restore-saga.json'

export type TuiRestorePhase = 'prepared' | 'conversation_committed' | 'native_committed'

export type TuiRestoreSaga = {
  version: 1
  phase: TuiRestorePhase
  txId: string
  commitId: string
  /** The session the restored conversation was written into (still its id even
   * when rollback must DELETE it). */
  sessionId: string
  /** Whether that session file existed before the restore; if not, rollback
   * deletes it rather than restoring a copy. */
  previousExisted: boolean
}

export function sagaPath(root: string): string {
  return join(root, '.bdynd', TUI_SAGA_FILE)
}

export function backupPath(configDir: string, sessionId: string): string {
  return join(configDir, 'sessions', `${sessionId}.jsonl.tui-restore-backup`)
}

/** The web agent's journal for this root, if one is pending. */
export function webSagaPresent(root: string): boolean {
  return existsSync(join(root, '.bdynd', WEB_SAGA_FILE))
}

export async function readSaga(root: string): Promise<TuiRestoreSaga | null> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(sagaPath(root), 'utf8')) as unknown
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (!raw || typeof raw !== 'object') throw new Error('恢复日志损坏，拒绝继续操作')
  const saga = raw as TuiRestoreSaga
  if (
    saga.version !== 1 ||
    (saga.phase !== 'prepared' &&
      saga.phase !== 'conversation_committed' &&
      saga.phase !== 'native_committed') ||
    typeof saga.txId !== 'string' ||
    typeof saga.commitId !== 'string' ||
    typeof saga.sessionId !== 'string'
  ) {
    throw new Error('恢复日志损坏，拒绝继续操作')
  }
  return saga
}

export async function writeSaga(root: string, saga: TuiRestoreSaga): Promise<void> {
  const path = sagaPath(root)
  await mkdir(join(root, '.bdynd'), { recursive: true })
  const tmp = `${path}.tmp`
  await writeFile(tmp, `${JSON.stringify(saga)}\n`, { mode: 0o600 })
  await renameWithRetry(tmp, path)
}

export async function removeSaga(root: string): Promise<void> {
  await unlink(sagaPath(root)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
}

export async function writeBackup(
  configDir: string,
  sessionId: string,
  file: SessionFile | null,
): Promise<void> {
  const path = backupPath(configDir, sessionId)
  await mkdir(join(configDir, 'sessions'), { recursive: true })
  if (!file) {
    await unlink(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    return
  }
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(file), 'utf8')
  await renameWithRetry(tmp, path)
}

export async function readBackup(
  configDir: string,
  sessionId: string,
): Promise<SessionFile | null> {
  try {
    return JSON.parse(await readFile(backupPath(configDir, sessionId), 'utf8')) as SessionFile
  } catch {
    return null
  }
}

export async function removeBackup(configDir: string, sessionId: string): Promise<void> {
  await unlink(backupPath(configDir, sessionId)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
}

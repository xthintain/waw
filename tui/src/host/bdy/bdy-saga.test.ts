/**
 * The journal is what lets a killed host tell "files restored, conversation
 * not yet" from "both restored". A journal that is silently ignored would let
 * the next restore run on a half-swapped root.
 */
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { SessionFile } from '../../local/history.js'
import {
  backupPath,
  readBackup,
  readSaga,
  removeBackup,
  removeSaga,
  sagaPath,
  webSagaPresent,
  writeBackup,
  writeSaga,
} from './bdy-saga.js'

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'waw-saga-'))
}

const saga = {
  version: 1 as const,
  phase: 'prepared' as const,
  txId: 'tx-1',
  commitId: 'sha256:abc',
  sessionId: 'session-12345678',
  previousExisted: false,
}

describe('restore saga', () => {
  it('writes under .bdynd with the TUI filename and reads it back', async () => {
    const root = await tempDir()
    await writeSaga(root, saga)
    expect(sagaPath(root)).toBe(join(root, '.bdynd', 'tui-restore-saga.json'))
    expect(await readSaga(root)).toEqual(saga)
    await removeSaga(root)
    expect(await readSaga(root)).toBeNull()
  })

  it('refuses a journal it cannot understand instead of guessing', async () => {
    const root = await tempDir()
    await writeSaga(root, saga)
    const path = sagaPath(root)
    await import('node:fs/promises').then((fs) =>
      fs.writeFile(path, JSON.stringify({ version: 9 }), 'utf8'),
    )
    await expect(readSaga(root)).rejects.toThrow(/损坏/)
  })

  it('does not treat its own file as the web agent journal', async () => {
    const root = await tempDir()
    await writeSaga(root, saga)
    expect(webSagaPresent(root)).toBe(false)
    const web = join(root, '.bdynd', 'agent-restore-saga.json')
    await import('node:fs/promises').then((fs) => fs.writeFile(web, '{}', 'utf8'))
    expect(webSagaPresent(root)).toBe(true)
  })
})

describe('conversation backup', () => {
  const file: SessionFile = {
    meta: {
      id: 'session-12345678',
      title: 'old',
      createdAt: 1,
      updatedAt: 2,
      workspaceRoot: '/tmp/p',
    },
    messages: [],
    blocks: [],
  }

  it('keeps the previous file beside the JSONL and restores it', async () => {
    const configDir = await tempDir()
    await writeBackup(configDir, file.meta.id, file)
    expect(backupPath(configDir, file.meta.id)).toMatch(/\.jsonl\.tui-restore-backup$/)
    expect(await readBackup(configDir, file.meta.id)).toEqual(file)
    await removeBackup(configDir, file.meta.id)
    expect(await readBackup(configDir, file.meta.id)).toBeNull()
  })

  it('records "nothing was there" by leaving no backup behind', async () => {
    const configDir = await tempDir()
    await writeBackup(configDir, file.meta.id, file)
    await writeBackup(configDir, file.meta.id, null)
    expect(await readBackup(configDir, file.meta.id)).toBeNull()
    const raw = await readFile(backupPath(configDir, file.meta.id), 'utf8').catch(() => 'missing')
    expect(raw).toBe('missing')
  })
})

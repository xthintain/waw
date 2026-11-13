/**
 * The attachment store.
 *
 * The web agent dedupes uploads by SHA-256 and hands the model a readable local
 * path. The TUI keeps the same policy on a plain filesystem, where two things
 * are easy to get wrong: the id doubles as a file name (so a hostile id must
 * not escape the store), and two uploads at once must not lose an index entry.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ATTACHMENT_POLICY,
  AttachmentError,
  attachmentsDir,
  deleteAttachment,
  listAttachments,
  loadAttachment,
  resolveAttachments,
  safeFilename,
  saveAttachment,
} from '../src/local/attachments.js'

const dirs: string[] = []

async function setup(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-attachments-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const text = (s: string) => Buffer.from(s, 'utf8')

describe('attachment store', () => {
  it('stores bytes content-addressed and reads them back', async () => {
    const dir = await setup()
    const { attachment, deduped } = await saveAttachment(dir, {
      filename: 'notes.md',
      contentType: 'text/markdown',
      data: text('# hello'),
    })
    expect(deduped).toBe(false)
    expect(attachment.id).toMatch(/^[0-9a-f]{64}$/)
    expect(attachment.contentHash).toBe(attachment.id)
    expect(attachment.size).toBe(7)
    expect(await readFile(attachment.path, 'utf8')).toBe('# hello')

    const found = await loadAttachment(dir, attachment.id)
    expect(found?.filename).toBe('notes.md')
    expect(await listAttachments(dir)).toHaveLength(1)
  })

  it('dedupes identical bytes instead of storing a second copy', async () => {
    const dir = await setup()
    const first = await saveAttachment(dir, {
      filename: 'a.txt',
      contentType: 'text/plain',
      data: text('same'),
    })
    const second = await saveAttachment(dir, {
      filename: 'b.txt',
      contentType: 'text/plain',
      data: text('same'),
    })
    expect(second.deduped).toBe(true)
    expect(second.attachment.id).toBe(first.attachment.id)
    // The first name wins: the content is the identity, not the label.
    expect(second.attachment.filename).toBe('a.txt')
    expect(await listAttachments(dir)).toHaveLength(1)
  })

  it('serialises concurrent writes so neither entry is lost', async () => {
    const dir = await setup()
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        saveAttachment(dir, {
          filename: `f${i}.txt`,
          contentType: 'text/plain',
          data: text(`body ${i}`),
        }),
      ),
    )
    expect(await listAttachments(dir)).toHaveLength(8)
  })

  it('refuses oversized and unsupported uploads', async () => {
    const dir = await setup()
    const tooBig = Buffer.alloc(ATTACHMENT_POLICY.maxFileBytes + 1)
    await expect(
      saveAttachment(dir, { filename: 'big.bin', contentType: 'application/pdf', data: tooBig }),
    ).rejects.toBeInstanceOf(AttachmentError)

    await expect(
      saveAttachment(dir, {
        filename: 'run.exe',
        contentType: 'application/x-msdownload',
        data: text('MZ'),
      }),
    ).rejects.toMatchObject({ code: 'bad_type' })
  })

  it('accepts source files the browser cannot type', async () => {
    const dir = await setup()
    // WebKitGTK reports no type at all for a .ts file; Chromium calls it
    // "video/mp2t". Both must land as text, not as an unsupported upload.
    const ts = await saveAttachment(dir, {
      filename: 'runner.ts',
      contentType: '',
      data: text('export const run = () => 1\n'),
    })
    expect(ts.attachment.contentType).toBe('text/plain')

    const windows = await saveAttachment(dir, {
      filename: 'store.ts',
      contentType: 'video/mp2t',
      data: text('export const store = {}\n'),
    })
    expect(windows.attachment.contentType).toBe('text/plain')

    // No extension at all: the bytes decide, so a plain README is still usable.
    const readme = await saveAttachment(dir, {
      filename: 'README',
      contentType: 'application/octet-stream',
      data: text('# notes\n'),
    })
    expect(readme.attachment.contentType).toBe('text/plain')
  })

  it('still refuses unknown binaries regardless of their name', async () => {
    const dir = await setup()
    await expect(
      saveAttachment(dir, {
        filename: 'blob.dat',
        contentType: 'application/octet-stream',
        data: Buffer.from([0x00, 0x01, 0x02, 0x03]),
      }),
    ).rejects.toMatchObject({ code: 'bad_type' })
  })

  it('keeps the filename inside the display, never a path', async () => {
    expect(safeFilename('../../etc/passwd')).toBe('passwd')
    expect(safeFilename('C:\\Users\\me\\a.txt')).toBe('a.txt')
    expect(safeFilename('\u0000\u0007')).toBe('attachment')
    const dir = await setup()
    const { attachment } = await saveAttachment(dir, {
      filename: '../../evil.txt',
      contentType: 'text/plain',
      data: text('x'),
    })
    expect(attachment.filename).toBe('evil.txt')
    expect(attachment.path.startsWith(attachmentsDir(dir))).toBe(true)
  })

  it('drops ids that no longer resolve and tolerates a missing blob', async () => {
    const dir = await setup()
    const { attachment } = await saveAttachment(dir, {
      filename: 'gone.txt',
      contentType: 'text/plain',
      data: text('bye'),
    })
    await rm(attachment.path)
    expect(await loadAttachment(dir, attachment.id)).toBeNull()
    // The dangling entry is pruned, so a later list does not offer a dead file.
    expect(await listAttachments(dir)).toHaveLength(0)
    expect(await resolveAttachments(dir, [attachment.id, 'not-an-id'])).toEqual([])
  })

  it('deletes an attachment and its blob', async () => {
    const dir = await setup()
    const { attachment } = await saveAttachment(dir, {
      filename: 'temp.txt',
      contentType: 'text/plain',
      data: text('t'),
    })
    await deleteAttachment(dir, attachment.id)
    expect(await listAttachments(dir)).toHaveLength(0)
    await expect(stat(attachment.path)).rejects.toBeTruthy()
  })

  it('treats a corrupt index as empty rather than crashing', async () => {
    const dir = await setup()
    await rm(attachmentsDir(dir), { recursive: true, force: true })
    await saveAttachment(dir, {
      filename: 'keep.txt',
      contentType: 'text/plain',
      data: text('k'),
    })
    await writeFile(join(attachmentsDir(dir), 'index.json'), '{not json', 'utf8')
    expect(await listAttachments(dir)).toEqual([])
  })
})

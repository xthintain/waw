/**
 * How an attached file reaches the model.
 *
 * The web agent splits this in two: images become `image_url` parts (OCR off),
 * everything else becomes a line naming its local path. The TUI has no OCR, so
 * it always takes that branch — and the user's own words must survive unchanged
 * next to it.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildUserContent,
  formatNonImageAttachmentLines,
} from '../src/plugins/attachment/user-content.js'
import type { StoredAttachment } from '../src/local/attachments.js'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function fixture(
  filename: string,
  contentType: string,
  body: Buffer | string,
): Promise<StoredAttachment> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-user-content-'))
  dirs.push(dir)
  const path = join(dir, filename)
  await writeFile(path, body)
  return {
    id: 'a'.repeat(64),
    filename,
    contentType,
    size: Buffer.byteLength(body),
    contentHash: 'a'.repeat(64),
    path,
    createdAt: 0,
  }
}

describe('buildUserContent', () => {
  it('leaves a plain turn untouched', async () => {
    expect(await buildUserContent('hello', [])).toBe('hello')
  })

  it('names a non-image file by its readable local path', async () => {
    const file = await fixture('notes.md', 'text/markdown', '# hi')
    const content = await buildUserContent('look at this', [file])
    expect(typeof content).toBe('string')
    expect(content).toContain('look at this')
    expect(content).toContain('[用户附件]')
    expect(content).toContain(`local_path=${file.path}`)
    expect(content).toContain('fs::read_file')
  })

  it('inlines an image as a data URL alongside the text', async () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    const file = await fixture('shot.png', 'image/png', png)
    const content = await buildUserContent('what is this', [file])
    expect(Array.isArray(content)).toBe(true)
    const parts = content as Array<Record<string, unknown>>
    expect(parts[0]).toEqual({ type: 'text', text: 'what is this' })
    expect(parts[1]).toMatchObject({
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${png.toString('base64')}` },
    })
  })

  it('falls back to the path line when an image cannot be read', async () => {
    const file = await fixture('gone.png', 'image/png', 'x')
    await rm(file.path)
    const content = await buildUserContent('', [file])
    expect(typeof content).toBe('string')
    expect(content).toContain(`local_path=${file.path}`)
  })
})

describe('formatNonImageAttachmentLines', () => {
  it('lists every file with type, size and id', async () => {
    const file = await fixture('a.txt', 'text/plain', 'abc')
    const block = formatNonImageAttachmentLines([file])
    expect(block).toContain('- a.txt (text/plain, 3 bytes)')
    expect(block).toContain(`id=${file.id}`)
  })
})

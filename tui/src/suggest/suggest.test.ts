/**
 * End-of-turn options: normalized once, replaced per turn, cleared on reply.
 *
 * The persistence matters as much as the frame: the desktop reconnects with
 * `after=-1` (no replay) and reads this file through the connect snapshot, so a
 * reload must never resurrect options the user already answered.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../feed/events.js'
import { createSuggestService } from './service.js'
import { listSuggestions, readSuggestion, suggestionFile, writeSuggestion } from './store.js'
import { normalizeSuggestOptions, SUGGEST_MAX_OPTIONS } from './types.js'

const roots: string[] = []

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'waw-suggest-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('normalizeSuggestOptions', () => {
  it('accepts strings and objects, defaulting value to label', () => {
    expect(
      normalizeSuggestOptions(['发布', { label: '不发布' }, { value: 'later', label: '稍后' }]),
    ).toEqual([
      { value: '发布', label: '发布' },
      { value: '不发布', label: '不发布' },
      { value: 'later', label: '稍后' },
    ])
  })

  it('dedupes by value and caps the menu at four', () => {
    const many = ['a', 'b', 'c', 'd', 'e', { label: 'a', value: 'a' }]
    expect(normalizeSuggestOptions(many)).toHaveLength(SUGGEST_MAX_OPTIONS)
    expect(normalizeSuggestOptions(many).map((o) => o.value)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('drops blank entries', () => {
    expect(normalizeSuggestOptions(['', '  ', {}, null, 3])).toEqual([])
  })
})

describe('suggestion store', () => {
  it('round-trips one slot per session and lists them for the snapshot', async () => {
    const root = await workspace()
    await writeSuggestion(root, {
      sessionId: 's1',
      prompt: '发布吗？',
      options: [
        { value: '发布', label: '发布', description: '推送 master' },
        { value: '不发布', label: '不发布' },
      ],
      updatedAt: 42,
    })

    await expect(readSuggestion(root, 's1')).resolves.toMatchObject({
      sessionId: 's1',
      prompt: '发布吗？',
      updatedAt: 42,
    })
    await expect(readSuggestion(root, 's2')).resolves.toBeNull()

    const rows = await listSuggestions(root)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.sessionId).toBe('s1')
    expect(rows[0]?.suggestion.options).toHaveLength(2)
  })

  it('treats a malformed file as absent rather than half-painting it', async () => {
    const root = await workspace()
    const file = suggestionFile(root, 'bad')
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, JSON.stringify({ version: 1, options: ['only one'], updatedAt: 1 }))
    await expect(readSuggestion(root, 'bad')).resolves.toBeNull()
    await expect(listSuggestions(root)).resolves.toEqual([])
  })
})

describe('suggest service', () => {
  it('writes the slot, emits the frame and replaces on the next turn', async () => {
    const root = await workspace()
    const events: AgentEvent[] = []
    const service = createSuggestService(root, (event) => events.push(event))

    const first = await service.show('s1', {
      prompt: '发布吗？',
      options: [{ label: '发布' }, { label: '不发布' }],
    })
    expect(first.ok).toBe(true)
    await expect(readSuggestion(root, 's1')).resolves.toMatchObject({ prompt: '发布吗？' })

    await service.show('s1', { options: ['继续', '停止'] })
    const saved = await readSuggestion(root, 's1')
    expect(saved?.options.map((o) => o.value)).toEqual(['继续', '停止'])

    expect(events.map((e) => e.type)).toEqual(['suggestions', 'suggestions'])
    const last = events[1]
    expect(last?.type === 'suggestions' ? last.suggestion?.options[0]?.value : null).toBe('继续')
  })

  it('refuses a menu with fewer than two distinct options', async () => {
    const root = await workspace()
    const service = createSuggestService(root, () => undefined)
    await expect(service.show('s1', { options: ['only'] })).resolves.toMatchObject({
      ok: false,
    })
    await expect(readSuggestion(root, 's1')).resolves.toBeNull()
  })

  it('clears the slot and tells clients to drop it', async () => {
    const root = await workspace()
    const events: AgentEvent[] = []
    const service = createSuggestService(root, (event) => events.push(event))
    await service.show('s1', { options: ['a', 'b'] })
    await service.clear('s1')
    await expect(readSuggestion(root, 's1')).resolves.toBeNull()
    expect(events.at(-1)).toMatchObject({ type: 'suggestions', suggestion: null })
  })

  it('files an id-less run under `current`', async () => {
    const root = await workspace()
    const service = createSuggestService(root, () => undefined)
    await service.show(undefined, { options: ['a', 'b'] })
    const body = JSON.parse(await readFile(suggestionFile(root), 'utf8')) as {
      sessionId: string
    }
    expect(body.sessionId).toBe('current')
  })
})

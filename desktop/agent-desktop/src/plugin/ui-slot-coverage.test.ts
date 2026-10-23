/**
 * The slot catalogue must match what the shell actually renders.
 *
 * A typo in `<UiSlot id="...">` is not a type error (ids are strings) and would
 * silently make a region unreachable, so the source is scanned here. The reverse
 * check keeps dead ids out of the contract plugins discover through
 * `api.ui.slots()`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { UI_SLOT_IDS } from './ui-slots'

const SRC = join(process.cwd(), 'src')

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return tsxFiles(full)
    return entry.endsWith('.tsx') ? [full] : []
  })
}

/** Every `id` passed to a `<UiSlot …>` element in the shell. */
function renderedSlotIds(): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const file of tsxFiles(SRC)) {
    const source = readFileSync(file, 'utf8')
    // `<UiSlot` … up to the first `>`: ids live in that opening tag only.
    for (const match of source.matchAll(/<UiSlot\b[^>]*?\bid="([^"]+)"/g)) {
      const id = match[1]!
      const where = relative(SRC, file)
      found.set(id, [...(found.get(id) ?? []), where])
    }
  }
  return found
}

describe('UI slot catalogue', () => {
  it('renders only ids the catalogue declares', () => {
    const known = new Set<string>(UI_SLOT_IDS)
    const unknown = [...renderedSlotIds()].filter(([id]) => !known.has(id))
    expect(unknown).toEqual([])
  })

  it('declares no id the shell never renders', () => {
    const rendered = new Set(renderedSlotIds().keys())
    expect(UI_SLOT_IDS.filter((id) => !rendered.has(id))).toEqual([])
  })
})

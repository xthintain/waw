import { describe, expect, it } from 'vitest'
import { takePickedFiles } from './picked-files'

/**
 * A file input as Chromium/Safari behave: `value = ''` empties the same live
 * FileList object the reader may still be holding.
 */
function fakeInput(files: unknown[]) {
  const state = {
    value: 'C:\\fakepath\\runner.ts',
    files: files as unknown as FileList,
  }
  return {
    get files() {
      return state.files
    },
    get value() {
      return state.value
    },
    set value(next: string) {
      state.value = next
      if (next === '') state.files = [] as unknown as FileList
    },
  }
}

describe('takePickedFiles', () => {
  it('keeps the files it read even though resetting the input empties them', () => {
    const picked = [{ name: 'runner.ts' }, { name: 'notes.md' }]
    const input = fakeInput(picked)
    expect(takePickedFiles(input)).toEqual(picked)
    // The reset still happened: the same file can be picked again.
    expect(input.value).toBe('')
    expect(input.files.length).toBe(0)
  })

  it('is safe when the picker was cancelled', () => {
    const input = fakeInput([])
    expect(takePickedFiles(input)).toEqual([])
  })
})

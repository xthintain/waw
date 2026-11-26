import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  configureGuidanceStore,
  effectiveUsage,
  guidanceFilePath,
  hasGuidanceOverride,
  resetGuidanceStore,
  saveGuidanceOverride,
} from './tool-guidance-store.js'

const dirs: string[] = []

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-guidance-store-'))
  dirs.push(dir)
  return dir
}

function readFile(dir: string): { version: number; usage: Record<string, string> } {
  return JSON.parse(readFileSync(guidanceFilePath(dir), 'utf8'))
}

afterEach(() => {
  resetGuidanceStore()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('guidance store', () => {
  it('lives beside the config, not in the source tree', () => {
    expect(guidanceFilePath('/home/u/.waw/tui')).toBe(
      join('/home/u/.waw/tui', 'tool-guidance.json'),
    )
  })

  it('reads what a previous process saved', () => {
    const dir = freshDir()
    writeFileSync(
      guidanceFilePath(dir),
      JSON.stringify({ version: 1, usage: { 'fs::read_file': '  先读再改  ' } }),
    )
    configureGuidanceStore(dir)
    expect(effectiveUsage('fs::read_file', '默认')).toBe('先读再改')
    expect(hasGuidanceOverride('fs::read_file')).toBe(true)
  })

  it('keeps the definition note for every other tool', () => {
    const dir = freshDir()
    configureGuidanceStore(dir)
    expect(effectiveUsage('fs::read_file', ' 默认 ')).toBe('默认')
    expect(effectiveUsage('fs::read_file', '   ')).toBeUndefined()
    expect(hasGuidanceOverride('fs::read_file')).toBe(false)
  })

  it('writes one atomic file and leaves no temp sibling', async () => {
    const dir = freshDir()
    configureGuidanceStore(dir)
    await saveGuidanceOverride(dir, 'fs::read_file', '只在要改文件时读。')
    expect(readFile(dir)).toEqual({ version: 1, usage: { 'fs::read_file': '只在要改文件时读。' } })
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('clears by saving an empty note', async () => {
    const dir = freshDir()
    configureGuidanceStore(dir)
    await saveGuidanceOverride(dir, 'fs::read_file', '自定义')
    await saveGuidanceOverride(dir, 'fs::read_file', '   ')
    expect(readFile(dir).usage).toEqual({})
    expect(hasGuidanceOverride('fs::read_file')).toBe(false)
  })

  it('serializes concurrent saves so the last one wins and the file stays whole', async () => {
    const dir = freshDir()
    configureGuidanceStore(dir)
    await Promise.all([
      saveGuidanceOverride(dir, 'a::one', '第一版'),
      saveGuidanceOverride(dir, 'b::two', '第二版'),
      saveGuidanceOverride(dir, 'c::three', '第三版'),
    ])
    expect(readFile(dir).usage).toEqual({
      'a::one': '第一版',
      'b::two': '第二版',
      'c::three': '第三版',
    })
  })

  it('quarantines a file it cannot parse and boots with the defaults', () => {
    const dir = freshDir()
    writeFileSync(guidanceFilePath(dir), '{"version":1,"usage":')
    configureGuidanceStore(dir)
    expect(effectiveUsage('fs::read_file', '默认')).toBe('默认')
    expect(readdirSync(dir).some((f) => f.startsWith('tool-guidance.json.corrupt-'))).toBe(true)
    expect(existsSync(guidanceFilePath(dir))).toBe(false)
  })
})

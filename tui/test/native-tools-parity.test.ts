// Rust contract and regression tests for `misc::*` and `fs::*`.
//
// Runs against the real `waw-tools` sidecar binary, skipping only when the
// binary has not been built (`pnpm build:waw-tools`).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-tools-parity-'))
const client = binary ? new WawTools(binary) : null

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

async function rustCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(name, args, { workspaceRoot: root })
}

function textOf(result: CallToolResult): string {
  const block = result.content[0]
  if (!block || block.type !== 'text') throw new Error('expected text content block')
  return block.text
}

function jsonOf(result: CallToolResult): Record<string, unknown> {
  return JSON.parse(textOf(result)) as Record<string, unknown>
}

const ISO_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

describe.skipIf(!binary)('Rust misc & fs tool contracts', () => {
  it('handles misc::echo and misc::calc including edge cases', async () => {
    const echo = await rustCall('misc::echo', { text: 'line 1\nline 2' })
    expect(echo.isError).not.toBe(true)
    expect(textOf(echo)).toBe('line 1\nline 2')

    const div = await rustCall('misc::calc', { a: 1, op: 'div', b: 4 })
    expect(div.isError).not.toBe(true)
    expect(textOf(div)).toBe('0.25')

    const divZero = await rustCall('misc::calc', { a: 1, op: 'div', b: 0 })
    expect(divZero.isError).toBe(true)
    expect(textOf(divZero)).toContain('division by zero')

    const badOp = await rustCall('misc::calc', { a: 2, op: 'nope', b: 3 })
    expect(badOp.isError).toBe(true)
    expect(textOf(badOp)).toContain('unknown op: nope')

    const missingB = await rustCall('misc::calc', { a: 1, op: 'add' })
    expect(missingB.isError).not.toBe(true)
    expect(textOf(missingB)).toBe('NaN')

    const nullA = await rustCall('misc::calc', { a: null, op: 'add', b: 2 })
    expect(nullA.isError).not.toBe(true)
    expect(textOf(nullA)).toBe('2')

    const large = await rustCall('misc::calc', { a: 1e21, op: 'add', b: 0 })
    expect(large.isError).not.toBe(true)
    expect(textOf(large)).toBe('1e+21')

    const tiny = await rustCall('misc::calc', { a: 1e-7, op: 'add', b: 0 })
    expect(tiny.isError).not.toBe(true)
    expect(textOf(tiny)).toBe('1e-7')
  })

  it('writes, reads, stats and lists files', async () => {
    const content = 'hello 世界\n'
    const expectedBytes = Buffer.byteLength(content, 'utf8')
    const write = await rustCall('fs::write_file', { path: 'nested/a.txt', content })
    expect(write.isError).not.toBe(true)
    expect(jsonOf(write)).toMatchObject({
      path: join(root, 'nested/a.txt'),
      bytes: expectedBytes,
    })

    const read = await rustCall('fs::read_file', { path: 'nested/a.txt' })
    expect(read.isError).not.toBe(true)
    expect(jsonOf(read)).toEqual({
      path: join(root, 'nested/a.txt'),
      content,
    })

    const statFile = await rustCall('fs::stat_path', { path: 'nested/a.txt' })
    expect(statFile.isError).not.toBe(true)
    const filePayload = jsonOf(statFile)
    expect(filePayload).toMatchObject({
      path: join(root, 'nested/a.txt'),
      size: expectedBytes,
      isDir: false,
    })
    expect(String(filePayload.modTime)).toMatch(ISO_TIME_RE)
    expect(typeof filePayload.mode).toBe('string')

    const statDir = await rustCall('fs::stat_path', { path: 'nested' })
    expect(statDir.isError).not.toBe(true)
    expect(jsonOf(statDir)).toMatchObject({
      path: join(root, 'nested'),
      isDir: true,
    })

    const listNested = await rustCall('fs::list_dir', { path: 'nested' })
    expect(listNested.isError).not.toBe(true)
    const nestedEntries = jsonOf(listNested).entries as Array<Record<string, unknown>>
    expect(nestedEntries).toHaveLength(1)
    expect(nestedEntries[0]).toMatchObject({
      name: 'a.txt',
      isDir: false,
      size: expectedBytes,
    })
    expect(String(nestedEntries[0]?.modTime)).toMatch(ISO_TIME_RE)

    const listRoot = await rustCall('fs::list_dir', {})
    expect(listRoot.isError).not.toBe(true)
    const rootNames = (jsonOf(listRoot).entries as Array<{ name: string }>).map((e) => e.name)
    expect(rootNames).toContain('nested')

    // Non-string path falls back to workspace root (".")
    const listNumeric = await rustCall('fs::list_dir', { path: 3 })
    expect(listNumeric.isError).not.toBe(true)
    const numericNames = (jsonOf(listNumeric).entries as Array<{ name: string }>).map((e) => e.name)
    expect(numericNames).toEqual(rootNames)
  })

  it('supports ranged read_file and includeHidden list_dir', async () => {
    await rustCall('fs::write_file', {
      path: 'ranged/lines.txt',
      content: '第一行\n第二行\n第三行\n第四行\n',
    })
    await rustCall('fs::write_file', { path: 'ranged/.dot', content: 'hidden\n' })

    const slice = await rustCall('fs::read_file', {
      path: 'ranged/lines.txt',
      startLine: 2,
      endLine: 3,
    })
    expect(slice.isError).not.toBe(true)
    expect(jsonOf(slice)).toEqual({
      path: join(root, 'ranged/lines.txt'),
      content: '2: 第二行\n3: 第三行',
      totalLines: 4,
      startLine: 2,
      endLine: 3,
    })

    const noNumbers = await rustCall('fs::read_file', {
      path: 'ranged/lines.txt',
      startLine: 2,
      endLine: 4,
      lineNumbers: false,
    })
    expect(noNumbers.isError).not.toBe(true)
    expect(jsonOf(noNumbers)).toEqual({
      path: join(root, 'ranged/lines.txt'),
      content: '第二行\n第三行\n第四行',
      totalLines: 4,
      startLine: 2,
      endLine: 4,
    })

    const allNumbered = await rustCall('fs::read_file', {
      path: 'ranged/lines.txt',
      lineNumbers: true,
    })
    expect(allNumbered.isError).not.toBe(true)
    expect(jsonOf(allNumbered)).toEqual({
      path: join(root, 'ranged/lines.txt'),
      content: '1: 第一行\n2: 第二行\n3: 第三行\n4: 第四行',
      totalLines: 4,
      startLine: 1,
      endLine: 4,
    })

    const pastEnd = await rustCall('fs::read_file', { path: 'ranged/lines.txt', startLine: 20 })
    expect(pastEnd.isError).not.toBe(true)
    expect(jsonOf(pastEnd)).toEqual({
      path: join(root, 'ranged/lines.txt'),
      content: '',
      totalLines: 4,
      startLine: 20,
      endLine: 4,
    })

    const hiddenOff = await rustCall('fs::list_dir', { path: 'ranged' })
    expect(hiddenOff.isError).not.toBe(true)
    const namesOff = (jsonOf(hiddenOff).entries as Array<{ name: string }>).map((e) => e.name)
    expect(namesOff).toEqual(['lines.txt'])

    const hiddenOn = await rustCall('fs::list_dir', { path: 'ranged', includeHidden: true })
    expect(hiddenOn.isError).not.toBe(true)
    const namesOn = (jsonOf(hiddenOn).entries as Array<{ name: string }>).map((e) => e.name).sort()
    expect(namesOn).toEqual(['.dot', 'lines.txt'])
  })

  it('creates directories and moves files', async () => {
    const mk = await rustCall('fs::mkdir', { path: 'made/deep' })
    expect(mk.isError).not.toBe(true)
    expect(jsonOf(mk)).toEqual({ path: join(root, 'made/deep') })
    expect(existsSync(join(root, 'made/deep'))).toBe(true)

    await rustCall('fs::write_file', { path: 'from.txt', content: 'x' })
    const mv = await rustCall('fs::move', { from: 'from.txt', to: 'moved/to.txt' })
    expect(mv.isError).not.toBe(true)
    expect(jsonOf(mv)).toEqual({
      from: join(root, 'from.txt'),
      to: join(root, 'moved/to.txt'),
    })
    expect(existsSync(join(root, 'from.txt'))).toBe(false)
    expect(readFileSync(join(root, 'moved/to.txt'), 'utf8')).toBe('x')
  })

  it('removes a file and refuses non-recursive directory removal', async () => {
    await rustCall('fs::write_file', { path: 'gone.txt', content: 'x' })
    const rmFile = await rustCall('fs::remove', { path: 'gone.txt' })
    expect(rmFile.isError).not.toBe(true)
    expect(jsonOf(rmFile)).toEqual({ path: join(root, 'gone.txt') })
    expect(existsSync(join(root, 'gone.txt'))).toBe(false)

    await rustCall('fs::mkdir', { path: 'not-a-file' })
    const rmDir = await rustCall('fs::remove', { path: 'not-a-file' })
    expect(rmDir.isError).toBe(true)
    expect(String(jsonOf(rmDir).error)).toContain('EISDIR')
    expect(existsSync(join(root, 'not-a-file'))).toBe(true)
  })

  it('enforces workspace fences and returns structured error shapes', async () => {
    const escape = await rustCall('fs::read_file', { path: '../escape' })
    expect(escape.isError).toBe(true)
    expect(String(jsonOf(escape).error)).toContain('path escapes workspace root')

    const absOutside = await rustCall('fs::read_file', { path: '/etc/passwd' })
    expect(absOutside.isError).toBe(true)
    expect(String(jsonOf(absOutside).error)).toContain('path escapes workspace root')

    const missingRead = await rustCall('fs::read_file', { path: 'missing.txt' })
    expect(missingRead.isError).toBe(true)
    expect(String(jsonOf(missingRead).error)).toContain('ENOENT')

    const missingStat = await rustCall('fs::stat_path', { path: 'missing.txt' })
    expect(missingStat.isError).toBe(true)
    expect(String(jsonOf(missingStat).error)).toContain('ENOENT')

    const missingList = await rustCall('fs::list_dir', { path: 'missing' })
    expect(missingList.isError).toBe(true)
    expect(String(jsonOf(missingList).error)).toContain('ENOENT')

    const noParent = await rustCall('fs::write_file', {
      path: 'no-parent/a.txt',
      content: 'x',
      mkdir: false,
    })
    expect(noParent.isError).toBe(true)
    expect(String(jsonOf(noParent).error)).toContain('ENOENT')

    const removeRoot = await rustCall('fs::remove', { path: '.' })
    expect(removeRoot.isError).toBe(true)
    expect(String(jsonOf(removeRoot).error)).toContain('cannot remove workspace root')

    const moveMissing = await rustCall('fs::move', { from: 'missing-a', to: 'missing-b' })
    expect(moveMissing.isError).toBe(true)
    expect(String(jsonOf(moveMissing).error)).toContain('ENOENT')
  })

  it('rejects extended Windows device names in Rust fs tools', async () => {
    const extended = [
      'CONIN$',
      'nested/CONOUT$.txt',
      'CLOCK$',
      'COM0',
      'LPT0.log',
      'COM\u00B9',
      'LPT\u00B2.txt',
    ]
    for (const bad of extended) {
      const read = await rustCall('fs::read_file', { path: bad })
      expect(read.isError, `read_file ${bad}`).toBe(true)
      expect(JSON.stringify(read), `read_file ${bad}`).toContain('path escapes workspace root')
      const write = await rustCall('fs::write_file', { path: bad, content: 'x' })
      expect(write.isError, `write_file ${bad}`).toBe(true)
      expect(JSON.stringify(write), `write_file ${bad}`).toContain('path escapes workspace root')
    }
  })
})

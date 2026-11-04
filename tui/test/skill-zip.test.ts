import { describe, expect, it } from 'vitest'
import { readZip } from '../src/plugin-hub/skill-book/zip-archive'
import { buildZip } from './helpers/zip-fixture'

describe('skill-book zip-archive', () => {
  it('reads store / deflate entries and nested directories', () => {
    const zip = buildZip([
      { path: 'SKILL.md', content: '# Skill\n' },
      { path: 'scripts/run.py', content: 'print("hi")\n', method: 'store' },
      { path: 'docs/', content: '' },
      { path: 'docs/guide.md', content: 'guide\n' },
    ])
    const entries = readZip(zip)
    expect(entries.map((entry) => entry.path)).toEqual([
      'SKILL.md',
      'scripts/run.py',
      'docs',
      'docs/guide.md',
    ])
    expect(entries[1]!.data.toString('utf8')).toBe('print("hi")\n')
    expect(entries.find((entry) => entry.path === 'docs')!.isDir).toBe(true)
  })

  it('rejects path traversal', () => {
    const zip = buildZip([{ path: '../evil.sh', content: 'rm -rf /' }])
    expect(() => readZip(zip)).toThrow(/路径穿越/)
  })

  it('rejects absolute paths', () => {
    const zip = buildZip([{ path: '/etc/passwd', content: 'x' }])
    expect(() => readZip(zip)).toThrow(/绝对路径/)
  })

  it('rejects symlink entries', () => {
    const zip = buildZip([
      { path: 'link', content: '/etc/passwd', externalAttrs: 0o120777 * 0x10000 },
    ])
    expect(() => readZip(zip)).toThrow(/符号链接/)
  })

  it('rejects duplicate paths and oversized entries', () => {
    expect(() =>
      readZip(
        buildZip([
          { path: 'a.md', content: '1' },
          { path: 'a.md', content: '2' },
        ]),
      ),
    ).toThrow(/重复路径/)
    expect(() =>
      readZip(buildZip([{ path: 'big.txt', content: 'x'.repeat(64) }]), { maxEntryBytes: 8 }),
    ).toThrow(/条目过大/)
  })

  it('accepts a large multi-book repository archive', () => {
    const files = Array.from({ length: 600 }, (_, i) => ({
      path: `skills/book-${i}/SKILL.md`,
      content: `# ${i}\n`,
    }))
    expect(readZip(buildZip(files))).toHaveLength(600)
  })

  it('still enforces a caller-supplied entry cap', () => {
    const zip = buildZip([
      { path: 'a.md', content: '1' },
      { path: 'b.md', content: '2' },
    ])
    expect(() => readZip(zip, { maxEntries: 1 })).toThrow(/条目过多/)
  })

  it('rejects a buffer that is not a ZIP at all', () => {
    expect(() => readZip(Buffer.from('not a zip'))).toThrow(/不是有效的 ZIP/)
  })
})

import { describe, expect, it } from 'vitest'
import { readZip } from '../src/business/plugin-hub/zip-archive'
import { buildZip } from './helpers/zip-fixture'

describe('zip-archive', () => {
  it('读取 store / deflate 条目与嵌套目录', () => {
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

  it('拒绝路径穿越', () => {
    const zip = buildZip([{ path: '../evil.sh', content: 'rm -rf /' }])
    expect(() => readZip(zip)).toThrow(/路径穿越/)
  })

  it('拒绝绝对路径', () => {
    const zip = buildZip([{ path: '/etc/passwd', content: 'x' }])
    expect(() => readZip(zip)).toThrow(/绝对路径/)
  })

  it('拒绝符号链接条目', () => {
    const zip = buildZip([
      { path: 'link', content: '/etc/passwd', externalAttrs: 0o120777 * 0x10000 },
    ])
    expect(() => readZip(zip)).toThrow(/符号链接/)
  })

  it('拒绝重复路径与超限条目', () => {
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
})

// classify-package 分类器单测：skill（多 md 绑定）/ mcp / plugin。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { classifyPackage } from '../src/business/plugin-hub/classify-package'

let dirs: string[] = []
function makeDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'clz-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

describe('classifyPackage', () => {
  it('目录含 SKILL.md → skill，且绑定 references 下多 md', () => {
    const d = makeDir()
    writeFileSync(join(d, 'SKILL.md'), '---\nname: my-skill\ndescription: d\n---\nmain')
    mkdirSync(join(d, 'references'))
    writeFileSync(join(d, 'references', 'api.md'), 'api doc')
    writeFileSync(join(d, 'references', 'examples.md'), 'examples')
    writeFileSync(join(d, 'README.md'), 'readme')
    const r = classifyPackage(d)
    expect(r.kind).toBe('skill')
    expect(r.skillFiles[0]).toBe('SKILL.md')
    expect(r.skillFiles).toContain('references/api.md')
    expect(r.skillFiles).toContain('references/examples.md')
    expect(r.skillFiles).toContain('README.md') // 同目录其它 md 也绑定
  })

  it('package.json 含 mcpServers → mcp', () => {
    const d = makeDir()
    writeFileSync(
      join(d, 'package.json'),
      JSON.stringify({ mcpServers: { x: { command: 'node' } } }),
    )
    expect(classifyPackage(d).kind).toBe('mcp')
  })

  it('依赖 @modelcontextprotocol → mcp', () => {
    const d = makeDir()
    writeFileSync(
      join(d, 'package.json'),
      JSON.stringify({ dependencies: { '@modelcontextprotocol/sdk': '^1' } }),
    )
    expect(classifyPackage(d).kind).toBe('mcp')
  })

  it('无标记 → plugin', () => {
    const d = makeDir()
    writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'foo' }))
    expect(classifyPackage(d).kind).toBe('plugin')
  })
})

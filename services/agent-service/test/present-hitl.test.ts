import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { buildPresentHitl } from '../src/business/tools/builtin/present-hitl'
import { presentArtifactStore } from '../src/business/tools/builtin/present-artifact.store'

describe('buildPresentHitl', () => {
  afterEach(() => {
    presentArtifactStore.dropNow('c1')
  })

  it('mermaid 项不读盘即可组 HITL', () => {
    const built = buildPresentHitl(
      {
        prompt: '选流程图',
        items: [{ kind: 'mermaid', title: 'A', mermaid: 'graph TD; A-->B' }],
      },
      { callId: 'c1', userId: 'u1' },
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.hitl.kind).toBe('present')
    expect(built.hitl.present?.items[0]?.mermaid).toContain('graph TD')
    expect(built.hitl.present?.mode).toBe('pick_one')
    expect(built.hitl.present?.layout).toBe('nine')
  })

  it('显式 layout=nine 并保留 css', () => {
    const built = buildPresentHitl(
      {
        layout: 'nine',
        css: '.waw-card{border-radius:2px}',
        items: Array.from({ length: 9 }, (_, i) => ({
          kind: 'text',
          id: `n${i + 1}`,
          title: `格${i + 1}`,
          text: String(i + 1),
        })),
      },
      { callId: 'c1', userId: 'u1' },
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.hitl.present?.layout).toBe('nine')
    expect(built.hitl.present?.items).toHaveLength(9)
    expect(built.hitl.present?.css).toContain('border-radius')
  })

  it('空 items 报错', () => {
    const built = buildPresentHitl({ items: [] }, { callId: 'c1', userId: 'u1' })
    expect(built.ok).toBe(false)
  })

  it('工作区 png 只索引路径，不复制文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-present-'))
    const file = join(root, 'shot.png')
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    writeFileSync(file, bytes)
    const built = buildPresentHitl(
      { items: [{ kind: 'image', path: file, title: '截图' }] },
      { callId: 'c1', userId: 'u1', sandboxRoot: root, writableRoots: [root] },
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const item = built.hitl.present?.items[0]
    expect(item?.kind).toBe('image')
    expect(item?.previewUrl).toBe('/api/present/c1/i1')
    const art = presentArtifactStore.get('u1', 'c1', 'i1')
    expect(art?.mime).toBe('image/png')
    expect(art?.source).toBe('path')
    if (art?.source !== 'path') return
    expect(art.absPath).toBe(file)
    expect(art.origin).toBe('workspace')
    expect(art.relPath).toBe('shot.png')
    expect(item?.provenance).toEqual({
      origin: 'workspace',
      relPath: 'shot.png',
      size: bytes.length,
    })
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file).equals(bytes)).toBe(true)
    expect('body' in art).toBe(false)
  })

  it('https 图只记 url 归属，不进预览缓存', () => {
    const built = buildPresentHitl(
      { items: [{ kind: 'image', url: 'https://example.com/a.png', title: '外链' }] },
      { callId: 'c1', userId: 'u1' },
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const item = built.hitl.present?.items[0]
    expect(item?.previewUrl).toBe('https://example.com/a.png')
    expect(item?.provenance).toEqual({ origin: 'https', url: 'https://example.com/a.png' })
    expect(presentArtifactStore.get('u1', 'c1', 'i1')).toBeUndefined()
  })

  it('mermaid 归属为 inline', () => {
    const built = buildPresentHitl(
      { items: [{ kind: 'mermaid', mermaid: 'graph TD; A-->B' }] },
      { callId: 'c1', userId: 'u1' },
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.hitl.present?.items[0]?.provenance?.origin).toBe('inline')
  })

  it('路径越出 writable roots 失败', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-present-'))
    const built = buildPresentHitl(
      { items: [{ kind: 'image', path: '/etc/passwd' }] },
      { callId: 'c1', userId: 'u1', sandboxRoot: root, writableRoots: [root] },
    )
    expect(built.ok).toBe(false)
  })

  it('https 图不进缓存', () => {
    const built = buildPresentHitl(
      { items: [{ kind: 'image', url: 'https://example.com/a.png', title: '远程' }] },
      { callId: 'c1', userId: 'u1' },
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.hitl.present?.items[0]?.previewUrl).toBe('https://example.com/a.png')
    expect(presentArtifactStore.get('u1', 'c1', 'i1')).toBeUndefined()
  })
})

// WorkspacesController.browse 单测：目录浏览的路径处理与结果形态。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkspacesController } from '../src/api/workspaces.controller'

// 需要最小注入（browse 不读 req.user / store），用 any 简化
function makeController() {
  return new WorkspacesController(
    {} as never, // WorkspaceProjectsStore
    {} as never, // SessionStore
    {} as never, // WorkspaceSettingsService
  )
}

describe('WorkspacesController.browse', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-browse-'))
    mkdirSync(join(dir, 'alpha'))
    mkdirSync(join(dir, 'beta'))
    mkdirSync(join(dir, 'nested', 'deep'), { recursive: true })
    writeFileSync(join(dir, 'file.txt'), 'x')
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('列出子目录（仅目录，不含文件）并按名排序', async () => {
    const c = makeController()
    const r = await c.browse(dir)
    expect(r.ok).toBe(true)
    expect(r.path).toBe(dir)
    expect(r.parent).not.toBeNull()
    const names = r.directories.map((d) => d.name)
    expect(names).toContain('alpha')
    expect(names).toContain('beta')
    expect(names).not.toContain('file.txt')
    // 排序（alpha < beta）
    expect(names[0]).toBe('alpha')
  })

  it('根目录 parent 为 null', async () => {
    const c = makeController()
    const r = await c.browse('/')
    expect(r.ok).toBe(true)
    expect(r.parent).toBeNull()
  })

  it('相对路径被规范化为绝对路径（自根开始）', async () => {
    const c = makeController()
    // 相对路径 → 从根解析
    const r = await c.browse('etc')
    expect(r.ok).toBe(true)
    expect(r.path.startsWith('/')).toBe(true)
    expect(r.path.endsWith('/etc')).toBe(true)
  })

  it('进入子目录可再次浏览', async () => {
    const c = makeController()
    const r = await c.browse(join(dir, 'nested'))
    expect(r.ok).toBe(true)
    expect(r.directories.map((d) => d.name)).toEqual(['deep'])
  })
})

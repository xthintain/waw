// WorkspacesController.browse / createDirectory 单测：目录选择与受约束目录创建。
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkspacesController } from '../src/api/workspaces.controller'
import { WorkspaceFsService } from '../src/business/workspaces/workspace-fs.service'

// 需要最小注入（browse / createDirectory 不读 req.user / store），用 never 简化
function makeController() {
  return new WorkspacesController(
    {} as never, // WorkspaceProjectsStore
    {} as never, // SessionStore
    {} as never, // WorkspaceSettingsService
    new WorkspaceFsService(),
  )
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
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

describe('WorkspacesController.createDirectory', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-directory-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('在已有父目录下创建单层 Git 项目根并返回绝对路径', async () => {
    const r = await makeController().createDirectory({ parentPath: dir, name: 'project-root' })
    expect(r.path).toBe(join(dir, 'project-root'))
    expect((await makeController().browse(r.path)).ok).toBe(true)
    expect(git(r.path, ['rev-parse', '--is-inside-work-tree'])).toBe('true')
    expect(git(r.path, ['symbolic-ref', '--short', 'HEAD'])).toBe('main')
    expect(git(r.path, ['config', '--local', 'user.name'])).toBe('WebUI Agent')
    expect(git(r.path, ['config', '--local', 'user.email'])).toBe('agent@localhost')
  })

  it('拒绝路径分隔符、点目录和空目录名', async () => {
    const c = makeController()
    for (const name of ['', '.', '..', 'nested/child', 'nested\\child']) {
      await expect(c.createDirectory({ parentPath: dir, name })).rejects.toThrow(
        'name must be a single directory name',
      )
    }
  })

  it('拒绝不存在的父目录和已有目标目录', async () => {
    const c = makeController()
    await expect(
      c.createDirectory({ parentPath: join(dir, 'missing'), name: 'child' }),
    ).rejects.toThrow()
    await c.createDirectory({ parentPath: dir, name: 'exists' })
    await expect(c.createDirectory({ parentPath: dir, name: 'exists' })).rejects.toThrow()
  })
})

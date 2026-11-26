// WorkspacesController.browse / createDirectory 单测：目录选择与受约束目录创建。
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, parse, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkspacesController } from '../src/api/workspaces.controller'
import {
  WorkspaceFsService,
  isDirectChildPath,
} from '../src/business/workspaces/workspace-fs.service'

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

  it('相对路径按文件系统/当前盘的根解析为绝对路径', async () => {
    const c = makeController()
    // 相对路径是「相对根」：用 cwd 相对其盘符根/文件系统根的写法做往返验证
    // （临时目录可能在另一个盘，无法用相对路径表达）。
    const rel = relative(parse(process.cwd()).root, process.cwd())
    const r = await c.browse(rel)
    expect(r.ok).toBe(true)
    expect(r.path).toBe(resolve(process.cwd()))
  })

  it('空参数从当前盘/文件系统根开始（不再拼 Windows 非法路径）', async () => {
    const c = makeController()
    const r = await c.browse()
    expect(r.ok).toBe(true)
    expect(r.path).toBe(parse(resolve(process.cwd())).root)
  })

  it('进入子目录可再次浏览，父级为真实上级目录', async () => {
    const c = makeController()
    const r = await c.browse(join(dir, 'nested'))
    expect(r.ok).toBe(true)
    expect(r.directories.map((d) => d.name)).toEqual(['deep'])
    expect(r.parent).toBe(resolve(dir))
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

describe('isDirectChildPath', () => {
  it.skipIf(process.platform === 'win32')('POSIX：根目录与普通目录都只算单层子项', () => {
    expect(isDirectChildPath('/', '/x')).toBe(true)
    expect(isDirectChildPath('/', '/')).toBe(false)
    expect(isDirectChildPath('/tmp', '/tmp/a')).toBe(true)
    expect(isDirectChildPath('/tmp', '/tmp/a/b')).toBe(false)
    expect(isDirectChildPath('/tmp', '/other')).toBe(false)
  })

  // 盘符根 / UNC 根自带尾分隔符，旧实现 `parent + sep` 拼出 `\\` / `\\\\` 而恒假。
  it.skipIf(process.platform !== 'win32')('win32：盘符根与 UNC 根可创建单层子目录', () => {
    expect(isDirectChildPath('D:\\', 'D:\\NewProject')).toBe(true)
    expect(isDirectChildPath('\\\\server\\share\\', '\\\\server\\share\\proj')).toBe(true)
    expect(isDirectChildPath('D:\\work', 'D:\\work\\proj')).toBe(true)
    expect(isDirectChildPath('D:\\work', 'D:\\work\\proj\\deep')).toBe(false)
    expect(isDirectChildPath('D:\\work', 'D:\\other')).toBe(false)
    expect(isDirectChildPath('D:\\Work', 'D:\\work\\proj')).toBe(true)
  })
})

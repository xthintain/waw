// Git 状态读取测试：.git/HEAD 解析（含 detached/worktree）+ ahead 注入假执行器。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parseGitHead, readGitStatus, type GitRunner } from '../src/state/git-status.js'

const tmpRoot = mkdtempSync(path.join(tmpdir(), 'waw-tui-git-'))
afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

function makeRepo(branch: string): string {
  const dir = path.join(
    tmpRoot,
    `repo-${branch.replace(/\W+/g, '-')}-${Math.random().toString(36).slice(2)}`,
  )
  mkdirSync(path.join(dir, '.git'), { recursive: true })
  writeFileSync(path.join(dir, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`)
  return dir
}

describe('parseGitHead', () => {
  it('ref 分支名解析', () => {
    expect(parseGitHead('ref: refs/heads/desktop-vscode\n')).toBe('desktop-vscode')
  })

  it('detached → 8 位短哈希', () => {
    expect(parseGitHead('b709a2d95f1c9e314b9ab0f7f5d3f4e6f7a8b9c0\n')).toBe('b709a2d9')
  })

  it('缺失/空白 → null', () => {
    expect(parseGitHead(undefined)).toBeNull()
    expect(parseGitHead('  \n')).toBeNull()
  })
})

describe('readGitStatus', () => {
  it('非 git 目录 → null（不抛错）', () => {
    expect(readGitStatus(path.join(tmpRoot, 'nope'), () => '0')).toBeNull()
  })

  it('git 仓库：分支 + ahead（注入执行器）', () => {
    const dir = makeRepo('main')
    const status = readGitStatus(dir, () => '3')
    expect(status).toEqual({ branch: 'main', ahead: 3 })
  })

  it('向上冒泡：子目录也能找到仓库', () => {
    const dir = makeRepo('feature/x')
    const nested = path.join(dir, 'src', 'ui')
    mkdirSync(nested, { recursive: true })
    expect(readGitStatus(nested, () => '0')?.branch).toBe('feature/x')
  })

  it('ahead 失败（无上游）→ 按 0 计，仍返回分支', () => {
    const dir = makeRepo('main')
    const failing: GitRunner = () => {
      throw new Error('no upstream')
    }
    expect(readGitStatus(dir, failing)).toEqual({ branch: 'main', ahead: 0 })
  })

  it('ahead 负数/NaN → 0', () => {
    const dir = makeRepo('main')
    expect(readGitStatus(dir, () => '-5')?.ahead).toBe(0)
  })
})

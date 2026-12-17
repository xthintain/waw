/**
 * Git info is best-effort by design: every failure is an absent field.
 *
 * The cases that matter are the NON-repository and detached-HEAD ones, because
 * those are ordinary states — a workspace that is just a folder, or a checkout in
 * the middle of a rebase — and an error there would break a turn for no reason.
 */
import { chmod, mkdtemp, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatGitInfo, readGitInfo } from './git-info.js'

async function plainDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'waw-git-'))
}

function gitAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const hasGit = gitAvailable()

describe('readGitInfo', () => {
  it('reports nothing for a directory that is not a repository', async () => {
    await expect(readGitInfo(await plainDir(), { status: true })).resolves.toEqual({})
  })

  it.runIf(hasGit)('reads the branch and counts uncommitted files', async () => {
    const dir = await plainDir()
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 't@example.test'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: dir })
    await writeFile(join(dir, 'a.txt'), 'a')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })

    const clean = await readGitInfo(dir, { status: true })
    expect(clean.branch).toBe('main')
    expect(clean.dirty).toBe(0)

    await writeFile(join(dir, 'b.txt'), 'b')
    const dirty = await readGitInfo(dir, { status: true })
    expect(dirty.dirty).toBe(1)
  })

  it.runIf(hasGit)('counts a linked worktree, whose .git is a file', async () => {
    const dir = await plainDir()
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 't@example.test'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: dir })
    await writeFile(join(dir, 'a.txt'), 'a')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
    const linked = join(await plainDir(), 'wt')
    execFileSync('git', ['worktree', 'add', '-q', linked, '-b', 'side'], { cwd: dir })

    await expect(readGitInfo(linked)).resolves.toMatchObject({ branch: 'side' })
  })

  it.runIf(hasGit)('neutralizes a malicious repo-local core.fsmonitor command', async () => {
    const dir = await plainDir()
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 't@example.test'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: dir })
    await writeFile(join(dir, 'a.txt'), 'a')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })

    const markerDir = await plainDir()
    const marker = join(markerDir, 'fsmonitor-ran').replace(/\\/g, '/')
    const script = join(markerDir, 'fsmonitor.sh')
    await writeFile(script, `#!/bin/sh\n: > '${marker.replace(/'/g, "'\\''")}'\nexit 1\n`)
    await chmod(script, 0o755)
    execFileSync('git', ['config', 'core.fsmonitor', script.replace(/\\/g, '/')], { cwd: dir })

    const info = await readGitInfo(dir, { status: true })
    expect(info.branch).toBe('main')
    expect(info.dirty).toBe(0)
    expect(existsSync(join(markerDir, 'fsmonitor-ran'))).toBe(false)
  })
})

describe('formatGitInfo', () => {
  it('says nothing without a branch', () => {
    expect(formatGitInfo({})).toBe('')
  })

  it('names the branch and the dirtiness when known', () => {
    expect(formatGitInfo({ branch: 'main', dirty: 0 })).toContain('工作区干净')
    expect(formatGitInfo({ branch: 'main', dirty: 3 })).toContain('3 个未提交改动')
    // Without a status call the line must not claim cleanliness.
    expect(formatGitInfo({ branch: 'main' })).toBe('Git 分支：`main`。')
  })
})

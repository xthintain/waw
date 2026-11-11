import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findRepoRoot, resolveTreeRoot } from './bdy-paths.js'

const previousHome = process.env.HOME

afterEach(() => {
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
})

describe('resolveTreeRoot', () => {
  it('creates a relative project under a moved ~/projects', async () => {
    const home = await mkdtemp(join(tmpdir(), 'waw-tree-home-'))
    process.env.HOME = home

    const result = await resolveTreeRoot('eng/demo')
    expect(result).toEqual({ root: await realpath(join(home, 'projects/eng/demo')) })
  })

  it('refuses the filesystem root and the projects container itself', async () => {
    expect(await resolveTreeRoot('/')).toEqual({
      error: expect.stringContaining('文件系统根目录'),
    })

    const home = await mkdtemp(join(tmpdir(), 'waw-tree-home-'))
    process.env.HOME = home
    expect(await resolveTreeRoot('~/projects')).toEqual({
      error: expect.stringContaining('~/projects 本身'),
    })
  })

  it('refuses home and the web-agent checkout', async () => {
    const home = await mkdtemp(join(tmpdir(), 'waw-tree-home-'))
    process.env.HOME = home
    expect(await resolveTreeRoot(home)).toEqual({
      error: expect.stringContaining('主目录'),
    })

    const repo = findRepoRoot()
    expect(repo).toBeTruthy()
    expect(await resolveTreeRoot(repo!)).toEqual({
      error: expect.stringContaining('web-agent 仓库'),
    })
  })

  it('refuses remote locations', async () => {
    expect(await resolveTreeRoot('ssh://host/data/ws')).toEqual({
      error: expect.stringContaining('只支持本机项目'),
    })
  })
})

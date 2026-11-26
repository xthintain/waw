import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findRepoRoot, resolveTreeRoot } from './bdy-paths.js'

const previousHome = process.env.HOME
const previousProfile = process.env.USERPROFILE

/** Point `os.homedir()` at a temp directory on either platform. */
function setHome(home: string): void {
  process.env.HOME = home
  // `os.homedir()` reads USERPROFILE on Windows, not HOME.
  if (process.platform === 'win32') process.env.USERPROFILE = home
}

afterEach(() => {
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  if (previousProfile === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = previousProfile
})

describe('resolveTreeRoot', () => {
  it('creates a relative project under a moved ~/projects', async () => {
    const home = await mkdtemp(join(tmpdir(), 'waw-tree-home-'))
    setHome(home)

    const result = await resolveTreeRoot('eng/demo')
    expect(result).toEqual({ root: await realpath(join(home, 'projects/eng/demo')) })
  })

  it('refuses the filesystem root and the projects container itself', async () => {
    expect(await resolveTreeRoot('/')).toEqual({
      error: expect.stringContaining('文件系统根目录'),
    })

    const home = await mkdtemp(join(tmpdir(), 'waw-tree-home-'))
    setHome(home)
    expect(await resolveTreeRoot('~/projects')).toEqual({
      error: expect.stringContaining('~/projects 本身'),
    })
  })

  it('refuses home and the web-agent checkout', async () => {
    const home = await mkdtemp(join(tmpdir(), 'waw-tree-home-'))
    setHome(home)
    expect(await resolveTreeRoot(home)).toEqual({
      error: expect.stringContaining('主目录'),
    })

    const repo = findRepoRoot()
    expect(repo).toBeTruthy()
    expect(await resolveTreeRoot(repo!)).toEqual({
      error: expect.stringContaining('waw 仓库'),
    })
  })

  it('refuses remote locations', async () => {
    expect(await resolveTreeRoot('ssh://host/data/ws')).toEqual({
      error: expect.stringContaining('只支持本机项目'),
    })
  })
})

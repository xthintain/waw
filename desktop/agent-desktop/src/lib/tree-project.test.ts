import { describe, expect, it } from 'vitest'
import { parseTreeProjectLocation } from './tree-project'

/**
 * The dialog's parser must agree with the host about what a path means: the
 * host owns creating and refusing directories, so anything accepted here but
 * rejected there turns into a long init that fails at the end. These cases pin
 * the shapes the dialog promises and the typos it stops before the request.
 *
 * Everything that is only a path on Windows is gated by `windows: true` — the
 * Linux build must keep rejecting drive and UNC input exactly as before.
 */
describe('parseTreeProjectLocation', () => {
  it('turns a relative name into a project under ~/projects', () => {
    expect(parseTreeProjectLocation('demo')).toEqual({
      ok: true,
      location: '~/projects/demo',
      name: 'demo',
    })
  })

  it('keeps multiple segments and derives the name from the last one', () => {
    expect(parseTreeProjectLocation('eng/demo')).toEqual({
      ok: true,
      location: '~/projects/eng/demo',
      name: 'demo',
    })
  })

  it('accepts an explicit ~/projects path unchanged', () => {
    expect(parseTreeProjectLocation('~/projects/eng/demo')).toEqual({
      ok: true,
      location: '~/projects/eng/demo',
      name: 'demo',
    })
  })

  it('accepts an existing absolute repository as it is', () => {
    expect(parseTreeProjectLocation('/data/repos/demo')).toEqual({
      ok: true,
      location: '/data/repos/demo',
      name: 'demo',
    })
  })

  it('drops trailing slashes and surrounding spaces', () => {
    expect(parseTreeProjectLocation('  eng/demo///  ')).toEqual({
      ok: true,
      location: '~/projects/eng/demo',
      name: 'demo',
    })
    expect(parseTreeProjectLocation('/data/repos/demo/')).toEqual({
      ok: true,
      location: '/data/repos/demo',
      name: 'demo',
    })
  })

  it.each([
    ['', '写一个项目路径'],
    ['ssh://host/data/ws', '工程树只支持本机目录'],
    ['/', '不能用磁盘根目录做工程树，请写具体项目目录'],
    ['~', '不能用主目录做工程树，请写具体项目目录'],
    ['~/projects', '不能用 ~/projects 本身，请写它下面的具体项目'],
    ['~/notes/demo', '~/ 下只支持 ~/projects/<项目>'],
    ['eng/../demo', '路径里不能有空段、.. 或反斜杠'],
    ['eng//demo', '路径里不能有空段、.. 或反斜杠'],
    ['eng/./demo', '路径里不能有空段、.. 或反斜杠'],
  ])('refuses %j before asking the host to init it', (input, error) => {
    expect(parseTreeProjectLocation(input)).toEqual({ ok: false, error })
  })

  it.each([
    ['C:', '写本机路径，不要写盘符路径'],
    ['C:\\', '写本机路径，不要写盘符路径'],
    ['C:/repos/demo', '写本机路径，不要写盘符路径'],
    ['C:repos', '写本机路径，不要写盘符路径'],
    ['eng\\demo', '路径里不能用反斜杠'],
    ['\\\\server\\share\\repo', '路径里不能用反斜杠'],
  ])('keeps the POSIX shell rejecting %j', (input, error) => {
    expect(parseTreeProjectLocation(input, { windows: false })).toEqual({ ok: false, error })
  })
})

describe('parseTreeProjectLocation on Windows', () => {
  it('accepts a drive path in either separator style', () => {
    expect(parseTreeProjectLocation('C:/repos/demo', { windows: true })).toEqual({
      ok: true,
      location: 'C:/repos/demo',
      name: 'demo',
    })
    expect(parseTreeProjectLocation('D:\\repos\\demo\\', { windows: true })).toEqual({
      ok: true,
      // Keeps the user's spelling; only the trailing separator goes.
      location: 'D:\\repos\\demo',
      name: 'demo',
    })
  })

  it('accepts a UNC repository', () => {
    expect(parseTreeProjectLocation('\\\\server\\share\\repo', { windows: true })).toEqual({
      ok: true,
      location: '\\\\server\\share\\repo',
      name: 'repo',
    })
  })

  it('still resolves names and ~/projects against the home directory', () => {
    expect(parseTreeProjectLocation('eng/demo', { windows: true })).toEqual({
      ok: true,
      location: '~/projects/eng/demo',
      name: 'demo',
    })
    expect(parseTreeProjectLocation('~/projects/demo', { windows: true })).toEqual({
      ok: true,
      location: '~/projects/demo',
      name: 'demo',
    })
  })

  it.each([
    // Drive roots are not a tree.
    ['C:', '不能用磁盘根目录做工程树，请写具体项目目录'],
    ['C:\\', '不能用磁盘根目录做工程树，请写具体项目目录'],
    ['/', '不能用磁盘根目录做工程树，请写具体项目目录'],
    // Drive-relative: the current directory on C:, not a project name. On
    // Windows a colon is illegal in a file name, so it must never reach mkdir.
    ['C:repos', '写完整路径，例如 C:\\repos\\demo'],
    ['C:repos/demo', '写完整路径，例如 C:\\repos\\demo'],
    ['eng\\demo', '路径里不能用反斜杠'],
  ])('refuses %j on Windows too', (input, error) => {
    expect(parseTreeProjectLocation(input, { windows: true })).toEqual({ ok: false, error })
  })
})

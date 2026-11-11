import { describe, expect, it } from 'vitest'
import { parseTreeProjectLocation } from './tree-project'

/**
 * The dialog's parser must agree with the host about what a path means: the
 * host owns creating and refusing directories, so anything accepted here but
 * rejected there turns into a long init that fails at the end. These cases pin
 * the shapes the dialog promises and the typos it stops before the request.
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
    ['C:/repos/demo', '写本机路径，不要写盘符路径'],
    ['eng\\demo', '路径里不能用反斜杠'],
    ['~', '不能用主目录做工程树，请写具体项目目录'],
    ['~/projects', '不能用 ~/projects 本身，请写它下面的具体项目'],
    ['~/notes/demo', '~/ 下只支持 ~/projects/<项目>'],
    ['eng/../demo', '路径里不能有空段、.. 或反斜杠'],
    ['eng//demo', '路径里不能有空段、.. 或反斜杠'],
    ['eng/./demo', '路径里不能有空段、.. 或反斜杠'],
  ])('refuses %j before asking the host to init it', (input, error) => {
    expect(parseTreeProjectLocation(input)).toEqual({ ok: false, error })
  })
})

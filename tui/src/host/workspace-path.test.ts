/**
 * A project location means one of three things, and the difference decides
 * whether the folder is made for the user. Getting this wrong is silent: the
 * conversation simply runs somewhere else (the host's cwd) instead of failing.
 */
import { describe, expect, it } from 'vitest'
import { projectsBase, resolveLocalLocation } from './workspace-path.js'

const HOME = '/home/me'

describe('resolveLocalLocation', () => {
  it('puts a bare name under ~/projects and asks for it to be created', () => {
    expect(resolveLocalLocation('my-app', HOME)).toEqual({
      root: '/home/me/projects/my-app',
      create: true,
    })
  })

  it('keeps nested relative names inside the projects dir', () => {
    expect(resolveLocalLocation('cli/tool', HOME)).toEqual({
      root: '/home/me/projects/cli/tool',
      create: true,
    })
  })

  it('expands a stored ~ path', () => {
    expect(resolveLocalLocation('~/projects/my-app', HOME)).toEqual({
      root: '/home/me/projects/my-app',
      create: true,
    })
    expect(resolveLocalLocation('~/src/app', HOME)).toEqual({
      root: '/home/me/src/app',
      create: true,
    })
  })

  it('leaves an absolute path alone and does not create it', () => {
    expect(resolveLocalLocation('/srv/app', HOME)).toEqual({ root: '/srv/app', create: false })
  })

  it('refuses to walk out of the projects dir', () => {
    expect(resolveLocalLocation('../elsewhere', HOME)).toBeNull()
    expect(resolveLocalLocation('a/../../b', HOME)).toBeNull()
  })

  it('treats an empty location as no binding', () => {
    expect(resolveLocalLocation('   ', HOME)).toBeNull()
  })

  it('names the base it resolves against', () => {
    expect(projectsBase(HOME)).toBe('/home/me/projects')
  })
})

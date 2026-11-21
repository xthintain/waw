/**
 * Auto-binding is the one place the desktop decides which remote project a
 * local directory belongs to. Every case where the answer is not "exactly one
 * obvious match" must end in "do nothing" — a wrong binding follows the
 * project forever and the first flush would upload into it.
 */
import { describe, expect, it } from 'vitest'
import {
  canonicalRemoteRoot,
  planNetdiskAutoBind,
  type RemoteProjectLike,
} from './netdisk-autobind'

const APP = '/apps/waw'

function remote(over: Partial<RemoteProjectLike> & { dirName: string }): RemoteProjectLike {
  return {
    remoteRoot: canonicalRemoteRoot(APP, over.dirName),
    name: over.dirName,
    bound: false,
    ...over,
  }
}

describe('planNetdiskAutoBind', () => {
  it('binds the canonical same-named remote, with its identity', () => {
    const plan = planNetdiskAutoBind({
      appRoot: APP,
      name: 'app',
      repos: [remote({ dirName: 'app', projectId: 'p-app' }), remote({ dirName: 'other' })],
    })
    expect(plan).toEqual({
      action: 'bind',
      remoteRoot: `${APP}/nd/repos/app`,
      projectId: 'p-app',
      name: 'app',
    })
  })

  it('falls back to a dirName match when the canonical path is absent', () => {
    const plan = planNetdiskAutoBind({
      appRoot: APP,
      name: 'app',
      repos: [remote({ dirName: 'app', remoteRoot: '/legacy/repos/app' })],
    })
    expect(plan).toMatchObject({ action: 'bind', remoteRoot: '/legacy/repos/app' })
  })

  it('does nothing when no remote matches', () => {
    expect(
      planNetdiskAutoBind({ appRoot: APP, name: 'app', repos: [remote({ dirName: 'other' })] }),
    ).toEqual({ action: 'none' })
  })

  it('reports ambiguity instead of guessing between same-named remotes', () => {
    const plan = planNetdiskAutoBind({
      appRoot: APP,
      name: 'app',
      repos: [
        remote({ dirName: 'app', remoteRoot: '/a/app' }),
        remote({ dirName: 'app', remoteRoot: '/b/app' }),
      ],
    })
    expect(plan.action).toBe('ambiguous')
    if (plan.action === 'ambiguous') expect(plan.candidates).toHaveLength(2)
  })

  it('leaves an already-bound remote alone', () => {
    expect(
      planNetdiskAutoBind({
        appRoot: APP,
        name: 'app',
        repos: [remote({ dirName: 'app', bound: true })],
      }),
    ).toEqual({ action: 'already-bound', remoteRoot: `${APP}/nd/repos/app` })
  })

  it('does not steal a remote whose identity belongs to another local project', () => {
    expect(
      planNetdiskAutoBind({
        appRoot: APP,
        name: 'app',
        localProjectId: 'local-a',
        repos: [remote({ dirName: 'app', projectId: 'local-b' })],
      }),
    ).toMatchObject({ action: 'bound-elsewhere', projectId: 'local-b' })
  })

  it('prefers the canonical path over a legacy dirName match', () => {
    const plan = planNetdiskAutoBind({
      appRoot: APP,
      name: 'app',
      repos: [
        remote({ dirName: 'app', remoteRoot: '/legacy/app' }),
        remote({ dirName: 'app', remoteRoot: `${APP}/nd/repos/app` }),
      ],
    })
    expect(plan).toMatchObject({ action: 'bind', remoteRoot: `${APP}/nd/repos/app` })
  })
})

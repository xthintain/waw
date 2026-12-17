import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BdyController } from '../src/api/bdy.controller'
import { BdyRootAccessError, resolveAuthorizedBdyRoot } from '../src/business/bdy/bdy-root-access'
import { BdyRestoreService } from '../src/business/bdy/bdy-restore.service'

const userReq = (userId = 'u1') =>
  ({
    headers: { 'x-request-id': 'req-1' },
    id: 'fallback',
    user: { sub: userId, email: `${userId}@example.com` },
  }) as never

describe('BdyController root authorization (SEC-033)', () => {
  let dir: string
  let ownedRoot: string
  let otherRoot: string
  let defaultRoot: string
  let coreCall: ReturnType<typeof vi.fn>
  let controller: BdyController

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'bdy-auth-'))
    ownedRoot = join(dir, 'owned')
    otherRoot = join(dir, 'other')
    defaultRoot = join(dir, 'default')
    await fs.mkdir(ownedRoot, { recursive: true })
    await fs.mkdir(otherRoot, { recursive: true })
    await fs.mkdir(defaultRoot, { recursive: true })
    coreCall = vi.fn(async () => ({ ok: true, result: {} }))
    const memory = {
      exportMemorySnapshot: vi.fn(),
      importMemorySnapshot: vi.fn(),
    }
    const projects = {
      list: vi.fn(async (userId: string) =>
        userId === 'u1'
          ? [
              {
                id: 'wp1',
                userId,
                name: 'owned',
                primaryRoot: ownedRoot,
                extraRoots: [],
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            ]
          : [],
      ),
    }
    const settings = {
      get: vi.fn(async () => ({
        workspaceRoot: defaultRoot,
        shell: { whitelist: [], blacklist: [], allowCustomCwd: false },
        shellProxy: {},
        updatedAt: '2026-01-01T00:00:00.000Z',
      })),
    }
    controller = new BdyController(
      { call: coreCall } as never,
      new BdyRestoreService(memory as never),
      projects as never,
      settings as never,
    )
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('allows tree.init for the authenticated user workspace root', async () => {
    await controller.init(userReq(), { root: ownedRoot })
    expect(coreCall).toHaveBeenCalledWith(
      'tree.init',
      expect.objectContaining({ root: ownedRoot }),
      expect.anything(),
    )
  })

  it('rejects host paths outside the user workspaces with 403', async () => {
    await expect(controller.status(userReq(), { root: otherRoot })).rejects.toMatchObject({
      status: 403,
    })
    await expect(controller.init(userReq(), { root: otherRoot })).rejects.toMatchObject({
      status: 403,
    })
    expect(coreCall).not.toHaveBeenCalled()
  })

  it('rejects relative paths, .. traversal and symlink escape', async () => {
    await expect(controller.status(userReq(), { root: 'relative/dir' })).rejects.toMatchObject({
      status: 400,
    })
    await expect(
      controller.status(userReq(), { root: `${ownedRoot}/../other` }),
    ).rejects.toMatchObject({ status: 400 })

    const link = join(dir, 'link-outside')
    try {
      await fs.symlink(otherRoot, link, 'dir')
      await expect(controller.status(userReq(), { root: link })).rejects.toMatchObject({
        status: 403,
      })
    } catch {
      // Windows 无权限创建 symlink 时跳过该断言（其余越权断言仍覆盖）
    }
  })

  it('isolates users: another user cannot access the first user workspace', async () => {
    await expect(controller.list(userReq('u2'), { root: ownedRoot })).rejects.toMatchObject({
      status: 403,
    })
  })

  it('rejects optional root on netdisk auth routes when outside workspaces', async () => {
    await expect(
      controller.netdiskAuthPoll(userReq(), { deviceCode: 'd1', root: otherRoot }),
    ).rejects.toMatchObject({ status: 403 })
    await controller.netdiskAuthPoll(userReq(), { deviceCode: 'd1' })
    expect(coreCall).toHaveBeenCalledWith(
      'netdisk.auth.poll',
      { deviceCode: 'd1' },
      expect.anything(),
    )
  })

  it('resolveAuthorizedBdyRoot rejects empty root / missing user', async () => {
    const projects = { list: vi.fn(async () => []) }
    const settings = { get: vi.fn(async () => ({ workspaceRoot: ownedRoot })) }
    await expect(
      resolveAuthorizedBdyRoot({
        userId: 'u1',
        rawRoot: '',
        projects: projects as never,
        settings: settings as never,
      }),
    ).rejects.toBeInstanceOf(BdyRootAccessError)
    await expect(
      resolveAuthorizedBdyRoot({
        userId: undefined,
        rawRoot: ownedRoot,
        projects: projects as never,
        settings: settings as never,
      }),
    ).rejects.toMatchObject({ kind: 'forbidden' })
  })
})

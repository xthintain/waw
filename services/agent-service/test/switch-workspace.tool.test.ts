import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import { InMemorySessionStore } from '../src/business/session-store'
import { WorkspaceProjectsStore } from '../src/business/workspaces/workspace-projects.store'
import { createSwitchWorkspaceHandler } from '../src/business/tools/switch-workspace.tool'

const baseCtx = { requestId: 'req-test', signal: new AbortController().signal }

describe('switch_workspace tool', () => {
  let dir: string
  let other: string
  let settingsPath: string
  let prevPath: string | undefined
  let prevRoot: string | undefined
  let prevMulti: string | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-ws-from-'))
    other = mkdtempSync(join(tmpdir(), 'waw-ws-to-'))
    settingsPath = join(dir, 'workspace-settings.json')
    prevPath = process.env.WORKSPACE_SETTINGS_PATH
    prevRoot = process.env.WORKSPACE_ROOT
    prevMulti = process.env.WAW_MULTI_WORKSPACE
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    process.env.WORKSPACE_ROOT = dir
    delete process.env.WAW_MULTI_WORKSPACE
  })

  afterEach(() => {
    if (prevPath === undefined) delete process.env.WORKSPACE_SETTINGS_PATH
    else process.env.WORKSPACE_SETTINGS_PATH = prevPath
    if (prevRoot === undefined) delete process.env.WORKSPACE_ROOT
    else process.env.WORKSPACE_ROOT = prevRoot
    if (prevMulti === undefined) delete process.env.WAW_MULTI_WORKSPACE
    else process.env.WAW_MULTI_WORKSPACE = prevMulti
    rmSync(dir, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  })

  describe('多工作区关闭（set_global）', () => {
    beforeEach(() => {
      process.env.WAW_MULTI_WORKSPACE = '0'
    })

    it('未批准时返回审批标记且不改根目录', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const handler = createSwitchWorkspaceHandler({ settings: svc })
      const result = await handler({ path: other, reason: '测切换' }, baseCtx)
      expect(result.isError).toBeFalsy()
      const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
      expect(text).toContain('__waw_workspace_switch_approval_required__')
      expect(text).toContain('"mode":"set_global"')
      expect(text).toContain(other)
      expect((await svc.get()).workspaceRoot).toBe(dir)
    })

    it('批准后永久写入新根目录', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const handler = createSwitchWorkspaceHandler({ settings: svc })
      const result = await handler(
        { path: other, reason: '已授权' },
        { ...baseCtx, workspaceSwitchApproved: true },
      )
      expect(result.isError).toBeFalsy()
      const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
      expect(text).toContain('"approved": true')
      expect(text).toContain('"mode": "set_global"')
      expect((await svc.get()).workspaceRoot).toBe(other)
    })

    it('目标不存在时直接报错', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const handler = createSwitchWorkspaceHandler({ settings: svc })
      const missing = join(dir, 'no-such-dir')
      const result = await handler({ path: missing }, baseCtx)
      expect(result.isError).toBe(true)
      const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
      expect(text).toMatch(/does not exist/)
    })

    it('目标是文件时直接报错', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const file = join(dir, 'not-a-dir.txt')
      writeFileSync(file, 'x')
      const handler = createSwitchWorkspaceHandler({ settings: svc })
      const result = await handler({ path: file }, baseCtx)
      expect(result.isError).toBe(true)
      const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
      expect(text).toMatch(/not a directory/)
    })

    it('路径相同则 unchanged，不要求审批', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const handler = createSwitchWorkspaceHandler({ settings: svc })
      const result = await handler({ path: dir }, baseCtx)
      expect(result.isError).toBeFalsy()
      const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
      expect(text).toContain('"unchanged": true')
      expect(text).not.toContain('__waw_workspace_switch_approval_required__')
    })

    it('相对路径相对当前根解析', async () => {
      const nested = join(dir, 'nested')
      mkdirSync(nested)
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const handler = createSwitchWorkspaceHandler({ settings: svc })
      const result = await handler({ path: 'nested' }, baseCtx)
      expect(result.isError).toBeFalsy()
      const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
      expect(text).toContain(nested)
      expect(text).toContain('__waw_workspace_switch_approval_required__')
    })
  })

  describe('多工作区开启', () => {
    it('path：HITL 后更新 Project primaryRoot，不改全局 settings', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const projects = new WorkspaceProjectsStore()
      const sessions = new InMemorySessionStore()
      const project = await projects.create('u1', { name: 'alpha', primaryRoot: dir })
      const session = await sessions.create('u1', 'chat', { workspaceId: project.id })
      const handler = createSwitchWorkspaceHandler({ settings: svc, projects, sessions })

      const pending = await handler(
        { path: other },
        { ...baseCtx, userId: 'u1', sessionId: session.id },
      )
      const pendingText =
        pending.content[0] && 'text' in pending.content[0] ? pending.content[0].text : ''
      expect(pendingText).toContain('"mode":"set_primary"')
      expect((await projects.get('u1', project.id))!.primaryRoot).toBe(dir)
      expect((await svc.get()).workspaceRoot).toBe(dir)

      const done = await handler(
        { path: other },
        {
          ...baseCtx,
          userId: 'u1',
          sessionId: session.id,
          workspaceSwitchApproved: true,
        },
      )
      expect(done.isError).toBeFalsy()
      expect((await projects.get('u1', project.id))!.primaryRoot).toBe(other)
      expect((await svc.get()).workspaceRoot).toBe(dir)
    })

    it('workspaceId：HITL 后迁移会话', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const projects = new WorkspaceProjectsStore()
      const sessions = new InMemorySessionStore()
      const a = await projects.create('u1', { name: 'alpha', primaryRoot: dir })
      const b = await projects.create('u1', { name: 'beta', primaryRoot: other })
      const session = await sessions.create('u1', 'chat', { workspaceId: a.id })
      const handler = createSwitchWorkspaceHandler({ settings: svc, projects, sessions })

      const pending = await handler(
        { workspaceId: b.id },
        { ...baseCtx, userId: 'u1', sessionId: session.id },
      )
      const pendingText =
        pending.content[0] && 'text' in pending.content[0] ? pending.content[0].text : ''
      expect(pendingText).toContain('"mode":"move_session"')
      expect((await sessions.get('u1', session.id))!.workspaceId).toBe(a.id)

      const done = await handler(
        { workspaceId: b.id },
        {
          ...baseCtx,
          userId: 'u1',
          sessionId: session.id,
          workspaceSwitchApproved: true,
        },
      )
      expect(done.isError).toBeFalsy()
      expect((await sessions.get('u1', session.id))!.workspaceId).toBe(b.id)
    })

    it('未归属会话改 primary 时报错', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const projects = new WorkspaceProjectsStore()
      const sessions = new InMemorySessionStore()
      const session = await sessions.create('u1', 'orphan')
      const handler = createSwitchWorkspaceHandler({ settings: svc, projects, sessions })
      const result = await handler(
        { path: other },
        { ...baseCtx, userId: 'u1', sessionId: session.id },
      )
      expect(result.isError).toBe(true)
      const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
      expect(text).toMatch(/未归属/)
    })
  })
})

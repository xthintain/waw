import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import { InMemorySessionStore } from '../src/business/session-store'
import { WorkspaceProjectsStore } from '../src/business/workspaces/workspace-projects.store'
import { createSwitchWorkspaceHandler } from '../src/business/tools/host/switch-workspace.tool'

const baseCtx = { requestId: 'req-test', signal: new AbortController().signal }

/** 工具把路径写进 JSON 文本：win32 反斜杠会被转义，断言要用同一编码。 */
function jsonInText(value: string): string {
  return JSON.stringify(value).slice(1, -1)
}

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
      expect(text).toContain(jsonInText(other))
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
      expect(text).toContain(jsonInText(nested))
      expect(text).toContain('__waw_workspace_switch_approval_required__')
    })
  })

  describe('多工作区开启', () => {
    it('path 未命中：HITL 未批准时返回审批标记（含新工作区名），不创建不迁移', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const projects = new WorkspaceProjectsStore()
      const sessions = new InMemorySessionStore()
      const project = await projects.create('u1', { name: 'alpha', primaryRoot: dir })
      const session = await sessions.create('u1', 'chat', { workspaceId: project.id })
      const handler = createSwitchWorkspaceHandler({ settings: svc, projects, sessions })

      const pending = await handler(
        { path: other, workspaceName: '我的新工作区' },
        { ...baseCtx, userId: 'u1', sessionId: session.id },
      )
      expect(pending.isError).toBeFalsy()
      const text = pending.content[0] && 'text' in pending.content[0] ? pending.content[0].text : ''
      expect(text).toContain('"mode":"move_workspace"')
      expect(text).toContain(jsonInText(other))
      expect(text).toContain('"targetWorkspaceName":"我的新工作区"')
      // 未批准：不新建、不迁移
      expect((await projects.list('u1')).length).toBe(1)
      expect((await sessions.get('u1', session.id))!.workspaceId).toBe(project.id)
    })

    it('path 未命中：批准后新建工作区并迁移会话（用 workspaceName）', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const projects = new WorkspaceProjectsStore()
      const sessions = new InMemorySessionStore()
      const project = await projects.create('u1', { name: 'alpha', primaryRoot: dir })
      const session = await sessions.create('u1', 'chat', { workspaceId: project.id })
      const handler = createSwitchWorkspaceHandler({ settings: svc, projects, sessions })

      const done = await handler(
        { path: other, workspaceName: '我的新工作区' },
        { ...baseCtx, userId: 'u1', sessionId: session.id, workspaceSwitchApproved: true },
      )
      expect(done.isError).toBeFalsy()
      const text = done.content[0] && 'text' in done.content[0] ? done.content[0].text : ''
      expect(text).toContain('"mode": "move_workspace"')
      expect(text).toContain('"created": true')
      const list = await projects.list('u1')
      expect(list.length).toBe(2)
      const created = list.find((p) => p.name === '我的新工作区')!
      expect(created.primaryRoot).toBe(other)
      expect((await sessions.get('u1', session.id))!.workspaceId).toBe(created.id)
    })

    it('path 未命中且不传 workspaceName：新建名取路径 basename', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const projects = new WorkspaceProjectsStore()
      const sessions = new InMemorySessionStore()
      const project = await projects.create('u1', { name: 'alpha', primaryRoot: dir })
      const session = await sessions.create('u1', 'chat', { workspaceId: project.id })
      const handler = createSwitchWorkspaceHandler({ settings: svc, projects, sessions })

      const done = await handler(
        { path: other },
        { ...baseCtx, userId: 'u1', sessionId: session.id, workspaceSwitchApproved: true },
      )
      expect(done.isError).toBeFalsy()
      const created = (await projects.list('u1')).find((p) => p.primaryRoot === other)!
      expect(created.name).toBe(basename(other))
      expect((await sessions.get('u1', session.id))!.workspaceId).toBe(created.id)
    })

    it('path 命中既有工作区（同 primaryRoot）：复用不新建并迁移', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const projects = new WorkspaceProjectsStore()
      const sessions = new InMemorySessionStore()
      const a = await projects.create('u1', { name: 'alpha', primaryRoot: dir })
      const b = await projects.create('u1', { name: 'beta', primaryRoot: other })
      const session = await sessions.create('u1', 'chat', { workspaceId: a.id })
      const handler = createSwitchWorkspaceHandler({ settings: svc, projects, sessions })

      const done = await handler(
        { path: other, workspaceName: '不生效的名字' },
        { ...baseCtx, userId: 'u1', sessionId: session.id, workspaceSwitchApproved: true },
      )
      expect(done.isError).toBeFalsy()
      const text = done.content[0] && 'text' in done.content[0] ? done.content[0].text : ''
      expect(text).toContain('"reused": true')
      expect(text).toContain('"workspaceName": "beta"')
      // 未新建：仍只有 2 个工作区
      expect((await projects.list('u1')).length).toBe(2)
      expect((await sessions.get('u1', session.id))!.workspaceId).toBe(b.id)
    })

    it('path 已在目标工作区：unchanged，不要求审批', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const projects = new WorkspaceProjectsStore()
      const sessions = new InMemorySessionStore()
      const a = await projects.create('u1', { name: 'alpha', primaryRoot: dir })
      const session = await sessions.create('u1', 'chat', { workspaceId: a.id })
      const handler = createSwitchWorkspaceHandler({ settings: svc, projects, sessions })

      const result = await handler(
        { path: dir },
        { ...baseCtx, userId: 'u1', sessionId: session.id },
      )
      expect(result.isError).toBeFalsy()
      const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
      expect(text).toContain('"unchanged": true')
    })

    it('未归属会话：path 自动新建工作区并迁移（不再报未归属）', async () => {
      const svc = new WorkspaceSettingsService()
      await svc.update({ workspaceRoot: dir })
      const projects = new WorkspaceProjectsStore()
      const sessions = new InMemorySessionStore()
      const session = await sessions.create('u1', 'orphan')
      const handler = createSwitchWorkspaceHandler({ settings: svc, projects, sessions })

      const done = await handler(
        { path: other, workspaceName: '落地工作区' },
        { ...baseCtx, userId: 'u1', sessionId: session.id, workspaceSwitchApproved: true },
      )
      expect(done.isError).toBeFalsy()
      const created = (await projects.list('u1')).find((p) => p.name === '落地工作区')!
      expect((await sessions.get('u1', session.id))!.workspaceId).toBe(created.id)
    })

    it('workspaceId：HITL 后迁移会话（回迁）', async () => {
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
  })
})

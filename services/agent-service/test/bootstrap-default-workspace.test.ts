import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InMemorySessionStore } from '../src/business/session-store'
import { WorkspaceProjectsStore } from '../src/business/workspaces/workspace-projects.store'
import {
  bootstrapDefaultWorkspace,
  DEFAULT_WORKSPACE_NAME,
} from '../src/business/workspaces/bootstrap-default-workspace'

describe('bootstrapDefaultWorkspace', () => {
  let root: string
  let prevMulti: string | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'waw-boot-'))
    prevMulti = process.env.WAW_MULTI_WORKSPACE
    delete process.env.WAW_MULTI_WORKSPACE
  })

  afterEach(() => {
    if (prevMulti === undefined) delete process.env.WAW_MULTI_WORKSPACE
    else process.env.WAW_MULTI_WORKSPACE = prevMulti
    rmSync(root, { recursive: true, force: true })
  })

  it('flag 关闭时跳过', async () => {
    process.env.WAW_MULTI_WORKSPACE = '0'
    const projects = new WorkspaceProjectsStore()
    const sessions = new InMemorySessionStore()
    const r = await bootstrapDefaultWorkspace({
      userId: 'u1',
      defaultRoot: root,
      projects,
      sessions,
    })
    expect(r.skipped).toBe(true)
    expect(await projects.list('u1')).toHaveLength(0)
  })

  it('无 Project 时创建默认工作区并挂靠孤儿会话', async () => {
    const projects = new WorkspaceProjectsStore()
    const sessions = new InMemorySessionStore()
    const s1 = await sessions.create('u1', 'a')
    const s2 = await sessions.create('u1', 'b')
    expect(s1.workspaceId).toBeUndefined()

    const r = await bootstrapDefaultWorkspace({
      userId: 'u1',
      defaultRoot: root,
      projects,
      sessions,
    })
    expect(r.skipped).toBe(false)
    expect(r.created).toBe(true)
    expect(r.attached).toBe(2)
    expect(r.project?.name).toBe(DEFAULT_WORKSPACE_NAME)
    expect((await sessions.get('u1', s1.id))!.workspaceId).toBe(r.project!.id)
    expect((await sessions.get('u1', s2.id))!.workspaceId).toBe(r.project!.id)
  })

  it('已有 Project 时只挂靠孤儿，不重复创建', async () => {
    const projects = new WorkspaceProjectsStore()
    const sessions = new InMemorySessionStore()
    const existing = await projects.create('u1', { name: 'alpha', primaryRoot: root })
    const orphan = await sessions.create('u1', 'orphan')
    await sessions.create('u1', 'owned', { workspaceId: existing.id })

    const r = await bootstrapDefaultWorkspace({
      userId: 'u1',
      defaultRoot: root,
      projects,
      sessions,
    })
    expect(r.created).toBe(false)
    expect(r.project?.id).toBe(existing.id)
    expect(r.attached).toBe(1)
    expect((await sessions.get('u1', orphan.id))!.workspaceId).toBe(existing.id)
    expect(await projects.list('u1')).toHaveLength(1)
  })

  it('挂在已删除 Project 上的会话会重新挂靠', async () => {
    const projects = new WorkspaceProjectsStore()
    const sessions = new InMemorySessionStore()
    const dangling = await sessions.create('u1', 'dangling', { workspaceId: 'wp-gone' })
    const r = await bootstrapDefaultWorkspace({
      userId: 'u1',
      defaultRoot: root,
      projects,
      sessions,
    })
    expect(r.created).toBe(true)
    expect(r.attached).toBe(1)
    expect((await sessions.get('u1', dangling.id))!.workspaceId).toBe(r.project!.id)
  })
})

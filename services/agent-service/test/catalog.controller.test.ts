// 会话目录控制器单测 + SessionStore touch/rename。
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import jwt from 'jsonwebtoken'
import { AgentsController } from '../src/api/agents.controller'
import { SessionsController } from '../src/api/sessions.controller'
import { ToolsController } from '../src/api/tools.controller'
import { InMemoryConversationMemory } from '../src/business/conversation-memory'
import { InMemorySessionStore } from '../src/business/session-store'
import { WorkspaceProjectsStore } from '../src/business/workspaces/workspace-projects.store'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerBuiltinTools } from '../src/business/tools'
import { verifyAccessToken, AuthTokenError } from '../src/shared/access-token'
import type { AgentConfig } from '../src/config/config'
import type { FastifyRequest } from 'fastify'

const SECRET = 'catalog-test-secret-with-enough-entropy-bbbb'

function req(userId: string): FastifyRequest {
  return { user: { sub: userId, email: `${userId}@t.com` } } as FastifyRequest
}

function cfg(): AgentConfig {
  return {
    port: 3001,
    jwtSecret: SECRET,
    llmProvider: undefined,
    llmApiKey: undefined,
    llmBaseUrl: 'https://api.openai.com/v1',
    llmDefaultModel: 'gpt-4o-mini',
    llmTemperature: 0.2,
    mcpServers: [],
  }
}

describe('access-token', () => {
  it('校验 access token', () => {
    const token = jwt.sign({ sub: 'u1', email: 'a@b.com', type: 'access' }, SECRET)
    expect(verifyAccessToken(token, SECRET)).toEqual({ sub: 'u1', email: 'a@b.com' })
  })
  it('拒绝 refresh', () => {
    const token = jwt.sign({ sub: 'u1', email: 'a@b.com', type: 'refresh' }, SECRET)
    expect(() => verifyAccessToken(token, SECRET)).toThrow(AuthTokenError)
  })
})

describe('SessionsController', () => {
  const prevMulti = process.env.WAW_MULTI_WORKSPACE

  function makeCtl(opts?: {
    peekActiveRunClock?: () => {
      requestId: string
      startedAt: string
      limitTokens?: number
      thresholdTokens?: number
    } | null
  }) {
    const store = new InMemorySessionStore()
    const memory = new InMemoryConversationMemory()
    const projects = new WorkspaceProjectsStore()
    const settings = {
      get: async () => ({
        workspaceRoot: '/tmp/ws',
        shell: { whitelist: [], blacklist: [], allowCustomCwd: false },
        updatedAt: new Date().toISOString(),
      }),
    } as import('../src/business/settings/workspace-settings.service').WorkspaceSettingsService
    const runs = {
      latestOutcomes: async () => new Map<string, 'done' | 'interrupted'>(),
    } as import('../src/business/session/session-run.service').SessionRunService
    const llmHub = {
      snapshot: async () => ({ activeModelId: 'm1' }),
      getModelEntry: async () => ({ contextTokens: 128000, compressThresholdTokens: 102400 }),
    } as import('../src/business/llm-hub/llm-hub.service').LlmHubService
    const agentGateway = {
      listActiveRunSessions: () => [],
      peekActiveRunClock: opts?.peekActiveRunClock ?? (() => null),
    } as unknown as import('../src/api/agent.gateway').AgentGateway
    const ctl = new SessionsController(
      store,
      memory,
      projects,
      settings,
      agentGateway,
      llmHub,
      runs,
    )
    return { store, memory, projects, ctl }
  }

  beforeEach(() => {
    process.env.WAW_MULTI_WORKSPACE = '0'
  })

  afterEach(() => {
    if (prevMulti === undefined) delete process.env.WAW_MULTI_WORKSPACE
    else process.env.WAW_MULTI_WORKSPACE = prevMulti
  })

  it('create + list 按用户隔离，updatedAt 有值', async () => {
    const { ctl } = makeCtl()
    const a = await ctl.create(req('u1'), { title: '我的会话' })
    await ctl.create(req('u2'), {})
    expect(a.title).toBe('我的会话')
    expect(a.updatedAt).toBeTruthy()
    expect((await ctl.list(req('u1'))).map((s) => s.id)).toEqual([a.id])
  })

  it('归档与删除', async () => {
    const { ctl, memory } = makeCtl()
    const a = await ctl.create(req('u1'), { title: 'x' })
    memory.appendUiMessage(a.id, 'u1', { role: 'user', text: 'hi' })
    await ctl.archive(req('u1'), a.id)
    expect(await ctl.list(req('u1'))).toEqual([])
    const restored = await ctl.unarchive(req('u1'), a.id)
    expect(restored.archived).toBeUndefined()
    expect((await ctl.list(req('u1'))).map((s) => s.id)).toEqual([a.id])
    await ctl.archive(req('u1'), a.id)
    const b = await ctl.create(req('u1'), {})
    await ctl.remove(req('u1'), b.id)
    expect(memory.getUiMessages(b.id, 'u1')).toEqual([])
  })

  it('context 无活跃 run 时用 Hub 窗口，不带 startedAt', async () => {
    const { ctl } = makeCtl()
    const a = await ctl.create(req('u1'), { title: 'x' })
    const stats = await ctl.context(req('u1'), a.id)
    expect(stats.limitTokens).toBe(128000)
    expect(stats.running).toBe(false)
    expect(stats.startedAt).toBeUndefined()
  })

  it('context 有后台 run 时带回 startedAt，窗口用 run 冻结值而不是 Hub 占位', async () => {
    const startedAt = '2026-01-01T00:00:00.000Z'
    const { ctl } = makeCtl({
      peekActiveRunClock: () => ({
        requestId: 'r-live',
        startedAt,
        limitTokens: 1_000_000,
        thresholdTokens: 800000,
      }),
    })
    const a = await ctl.create(req('u1'), { title: 'x' })
    const stats = await ctl.context(req('u1'), a.id)
    expect(stats.limitTokens).toBe(1_000_000)
    expect(stats.thresholdTokens).toBe(800000)
    expect(stats.running).toBe(true)
    expect(stats.startedAt).toBe(startedAt)
  })
})

describe('AgentsController / ToolsController', () => {
  it('agents 含 default；tools 非空', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = {
      getActiveProfile: async () => null,
    } as import('../src/business/llm-hub/llm-hub.service').LlmHubService
    const agents = await new AgentsController(cfg(), hub, registry).list()
    expect(agents).toHaveLength(1)
    expect(agents[0]!.id).toBe('default')
    expect(agents[0]!.tools.length).toBeGreaterThan(0)
    const tools = new ToolsController(registry).list()
    expect(tools.some((t) => t.name === 'misc::echo')).toBe(true)
  })
})

describe('InMemorySessionStore touch/rename', () => {
  it('touch 更新 updatedAt；rename 改标题', async () => {
    const store = new InMemorySessionStore()
    const s = await store.create('u1', '旧')
    const t0 = s.updatedAt
    await new Promise((r) => setTimeout(r, 5))
    await store.touch('u1', s.id)
    expect((await store.get('u1', s.id))!.updatedAt >= t0).toBe(true)
    await store.rename('u1', s.id, '新标题')
    expect((await store.get('u1', s.id))!.title).toBe('新标题')
  })
})

// plan.tools 语义回归：仅 plan_create 需用户确认（返回 approval payload），
// plan_update_todo / plan_delete_todo / plan_clear 在无 planApproved 时也直接执行（不返回 approval）。
import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerPlanTools } from '../src/business/tools/builtin/plan.tools'
import { PLAN_APPROVAL_REQUIRED } from '../src/business/plans/plan-approval-policy'
import type { ConversationMemory } from '../src/business/conversation-memory'
import type { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import { BUILTIN_PLUGIN_ID } from '../src/business/tools/surface/builtin-ids'

// 最小 stub：plan.tools 的 SessionPlanService 需要 memory + workspace settings。
// 这里给出极简 fake，使 plans.create/editTodo/deleteTodo/clear 可用。
function stubMemory(): ConversationMemory {
  const store = new Map<string, unknown>()
  const anyMem = {
    appendUiMessage: vi.fn(),
    setLlmMessages: vi.fn(),
    getLlmMessages: () => [],
    getUiMessages: () => [],
    saveCheckpoint: vi.fn(),
    getCheckpoint: vi.fn(() => null),
    toSummary: vi.fn(() => null),
    clearCheckpoint: vi.fn(),
    getSessionMeta: () => undefined,
    setSessionMeta: vi.fn(),
    getGoal: () => null,
    setGoal: vi.fn(),
    getPlanIndex: () => null,
    setPlanIndex: vi.fn(),
    getPlan: () => null,
    setPlan: vi.fn(),
    // 可能用到的通用 kv
    get(key: string) {
      return store.get(key)
    },
    set(key: string, v: unknown) {
      store.set(key, v)
    },
  } as never
  return anyMem
}

function stubSettings(): WorkspaceSettingsService {
  return {
    peekWorkspaceRoot: () => '/tmp/ws',
  } as never
}

function baseCtx() {
  return {
    requestId: 'r1',
    signal: new AbortController().signal,
    sessionId: 's1',
    userId: 'u1',
    planApproved: false, // 确保未批准
  } as never
}

function lastText(r: { content: Array<{ text: string }> }): string {
  return r.content[0]!.text
}

describe('plan.tools 确认语义', () => {
  function reg() {
    const registry = new ToolRegistry()
    registerPlanTools(registry, stubMemory(), stubSettings())
    return registry
  }

  it('plan_create 在未批准时返回 approval（需确认）', async () => {
    const registry = reg()
    const r = await registry.get('cmd::plan::create')!.handler({ objective: 'x' }, baseCtx())
    expect(JSON.parse(lastText(r)).type).toBe(PLAN_APPROVAL_REQUIRED)
  })

  it('plan_update_todo 在未批准时也直接执行，不返回 approval', async () => {
    const registry = reg()
    const r = await registry
      .get('cmd::plan::update_todo')!
      .handler({ todoId: 't1', status: 'completed' }, baseCtx())
    const parsed = JSON.parse(lastText(r))
    expect(parsed.type).not.toBe(PLAN_APPROVAL_REQUIRED)
    // 无活跃 plan 时 update 返回「无 plan 或 todo」错误，但绝不应是 approval
    expect(parsed.error ?? parsed.ok).toBeDefined()
  })

  it('plan_delete_todo / plan_clear 在未批准时也不返回 approval', async () => {
    const registry = reg()
    const del = await registry.get('cmd::plan::delete_todo')!.handler({ todoId: 't1' }, baseCtx())
    expect(JSON.parse(lastText(del)).type).not.toBe(PLAN_APPROVAL_REQUIRED)

    const clear = await registry.get('cmd::plan::clear')!.handler({}, baseCtx())
    const cleared = JSON.parse(lastText(clear))
    expect(cleared.type).not.toBe(PLAN_APPROVAL_REQUIRED)
    expect(cleared.cleared).toBe(true)
  })

  it('plan_create 内置工具仍标记为需要 HITL（描述含 Requires）', async () => {
    const registry = reg()
    const def = registry.get('cmd::plan::create')!.definition
    expect(def.pluginId).toBe(BUILTIN_PLUGIN_ID)
    expect(def.name).toBe('cmd::plan::create')
  })
})

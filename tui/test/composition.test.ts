// composition 冒烟测试：stub 演示模式下注册工具面 + runner 全链工具循环
//（stub 模拟 echo 工具调用 → executor 真执行 → 回喂 → 结束契约 → done）。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { AgentStreamEvent } from '@waw/shared-types'
import { createComposition } from '../src/agent/composition.js'

// 隔离真实 ~/.waw/tui：hub bootstrap 会写 plugin-slots.json，测试一律走临时 configDir
const testDataDir = mkdtempSync(join(tmpdir(), 'wah-comp-'))
const testEnv = { TUI_CONFIG_DIR: testDataDir } as NodeJS.ProcessEnv
afterAll(() => rmSync(testDataDir, { recursive: true, force: true }))

describe('createComposition（stub 演示模式）', () => {
  const composition = createComposition({ workspaceRoot: process.cwd(), env: testEnv })

  it('无 apiKey → llm=null（调用方降级 StubLlm）', () => {
    expect(composition.llm).toBeNull()
  })

  it('内置工具面注册齐全：shell/fs/echo/ask_human', () => {
    const names = composition.registry.list().map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'shell::exec',
        'fs::read_file',
        'fs::write_file',
        'misc::echo',
        'misc::ask_human',
      ]),
    )
    expect(composition.registry.list().every((t) => t.pluginId === 'hub:builtin')).toBe(true)
  })

  it('toOpenAiTools 与注册表一致（runner 每轮重取即插件接口）', () => {
    expect(composition.registry.toOpenAiTools().map((t) => t.function.name)).toEqual(
      composition.registry.list().map((t) => t.name),
    )
  })

  it('buildSystemPrompt 注入工作区根与工具目录', () => {
    const prompt = composition.buildSystemPrompt()
    expect(prompt).toContain(process.cwd())
    expect(prompt).toContain('shell::exec')
    expect(prompt).toContain('fs::read_file')
  })
})

describe('composition 装配冒烟（17 工具）', () => {
  it('createComposition 后 registry.list() 恰为 17 个内置/元工具；hub/store/surface 挂好', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-comp-'))
    const comp = createComposition({
      workspaceRoot: dir,
      env: { TUI_CONFIG_DIR: dir } as NodeJS.ProcessEnv,
    })
    const names = comp.registry.list().map((d) => d.name)
    for (const n of [
      'shell::exec',
      'fs::read_file',
      'fs::write_file',
      'misc::echo',
      'misc::ask_human',
      'cmd::apply_patch',
      'tool::search',
      'tool::load',
      'shell::register',
      'shell::disable',
      'shell::enable',
      'shell::list',
      'plugin::list',
      'plugin::configure',
      'plugin::reload',
      'plugin::uninstall',
      'plugin::import',
    ]) {
      expect(names).toContain(n)
    }
    expect(comp.registry.list().length).toBe(17)
    expect(comp.pluginHub).not.toBeNull()
    expect(comp.toolSurface).toBeDefined()
    // 等 fire-and-forget bootstrap 落盘完成后清理（避免 rmSync 与并发写冲突）
    await new Promise<void>((resolve) => setImmediate(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('runner 全链（stub echo 工具循环）', () => {
  it('事件序列：tool_call(echo) → tool_result → token… → done；messages 经 onMessagesUpdate 落盘', async () => {
    const composition = createComposition({ workspaceRoot: process.cwd(), env: testEnv })
    const events: AgentStreamEvent[] = []
    const updates: number[] = []
    const abort = new AbortController()
    for await (const event of composition.runner.run({
      input: '演示一下工具循环',
      requestId: 'req-test',
      signal: abort.signal,
      tools: () => composition.registry.toOpenAiTools(),
      onMessagesUpdate: (messages) => updates.push(messages.length),
    })) {
      events.push(event)
      if (events.length > 50) break // 防御：异常路径别挂死测试
    }
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['tool_call', 'tool_result', 'token', 'done']),
    )
    const toolCall = events.find((e) => e.type === 'tool_call')
    expect(toolCall).toMatchObject({ tool: 'misc::echo' })
    const toolResult = events.find((e) => e.type === 'tool_result')
    expect(toolResult?.type === 'tool_result' && toolResult.result.isError).toBeFalsy()
    // 消息轨迹：user → assistant(tool_calls) → tool → assistant(text)
    expect(updates.at(-1)).toBe(4)
    // done 是最后事件（结束契约）
    expect(events.at(-1)?.type).toBe('done')
  })

  it('中断：signal 已 abort 时产 interrupted 收尾', async () => {
    const composition = createComposition({ workspaceRoot: process.cwd(), env: testEnv })
    const abort = new AbortController()
    abort.abort()
    const types: string[] = []
    for await (const event of composition.runner.run({
      input: 'x',
      signal: abort.signal,
      tools: () => composition.registry.toOpenAiTools(),
    })) {
      types.push(event.type)
    }
    expect(types).toContain('interrupted')
  })
})

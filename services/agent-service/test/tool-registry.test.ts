// harness 单测：ToolRegistry 注册/查找/toOpenAiTools + ToolExecutor 执行/错误包装/日志。
import { describe, expect, it } from 'vitest'
import pino from 'pino'
import { ToolExecutor } from '../src/business/tools/surface/tool-executor'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerBuiltinTools } from '../src/business/tools'

const ctx = { requestId: 'req-test', signal: new AbortController().signal }
const silentLogger = pino({ level: 'silent' })

function setup(): { registry: ToolRegistry; executor: ToolExecutor } {
  const registry = new ToolRegistry()
  registerBuiltinTools(registry)
  return { registry, executor: new ToolExecutor(registry, silentLogger) }
}

describe('ToolRegistry', () => {
  it('注册后可按名查找并列出', () => {
    const { registry } = setup()
    expect(registry.get('misc::echo')?.definition.name).toBe('misc::echo')
    const names = registry.list().map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'misc::echo',
        'misc::calc',
        'misc::now',
        'web::fetch',
        'shell::exec',
        'browser_use',
        'misc::ask_human',
        'ui::present',
        'bdy::ls',
        'code::map',
        'code::syntax',
      ]),
    )
  })

  it('重复注册同名工具抛错', () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    expect(() => registerBuiltinTools(registry)).toThrow(/already registered/)
  })

  it('toOpenAiTools 产出 OpenAI tool_use 协议结构', () => {
    const { registry } = setup()
    const tools = registry.toOpenAiTools()
    const echo = tools.find((t) => t.function.name === 'misc::echo')
    expect(echo).toEqual({
      type: 'function',
      function: {
        name: 'misc::echo',
        description: expect.any(String),
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: expect.any(String) },
            description: {
              type: 'string',
              description: expect.any(String),
            },
          },
          required: ['description', 'text'],
        },
      },
    })
  })

  it('tools[] 的 description 带上工具自己的 usage（用法：…）', () => {
    const { registry } = setup()
    const calc = registry.toOpenAiTools().find((t) => t.function.name === 'misc::calc')
    expect(calc?.function.description).toContain('用法：')
    expect(calc?.function.description).toContain('不要在正文手算')
  })

  it('toOpenAiTools 注入的 description 执行前会被剥离', async () => {
    const { executor } = setup()
    const r = await executor.call('misc::echo', { description: '测链路', text: 'hi' }, ctx)
    expect(r).toEqual({ content: [{ type: 'text', text: 'hi' }] })
  })
})

describe('ToolExecutor', () => {
  it('echo 工具原样返回', async () => {
    const { executor } = setup()
    const r = await executor.call('misc::echo', { text: 'hi' }, ctx)
    expect(r).toEqual({ content: [{ type: 'text', text: 'hi' }] })
    expect(r.isError).toBeFalsy()
  })

  it('calculator add 正确求值', async () => {
    const { executor } = setup()
    const r = await executor.call('misc::calc', { a: 2, op: 'add', b: 3 }, ctx)
    expect(r.content[0]).toEqual({ type: 'text', text: '5' })
  })

  it('calculator 除零返回 isError', async () => {
    const { executor } = setup()
    const r = await executor.call('misc::calc', { a: 1, op: 'div', b: 0 }, ctx)
    expect(r.isError).toBe(true)
  })

  it('shell_exec 执行 echo', async () => {
    const { executor } = setup()
    const r = await executor.call('shell::exec', { command: 'echo hi-shell' }, ctx)
    expect(r.isError).toBeFalsy()
    const parsed = JSON.parse((r.content[0] as { text: string }).text) as { stdout: string }
    expect(parsed.stdout.trim()).toBe('hi-shell')
  })

  it('未知工具返回 tool not found + isError', async () => {
    const { executor } = setup()
    const r = await executor.call('nope', {}, ctx)
    expect(r.isError).toBe(true)
    expect((r.content[0] as { text: string }).text).toContain('tool not found')
  })

  it('工具抛异常被捕获为 isError 结果', async () => {
    const registry = new ToolRegistry()
    registry.register(
      { name: 'boom', description: '总是抛错', inputSchema: { type: 'object' }, source: 'builtin' },
      async () => {
        throw new Error('boom!')
      },
    )
    const executor = new ToolExecutor(registry, silentLogger)
    const r = await executor.call('boom', {}, ctx)
    expect(r.isError).toBe(true)
    expect((r.content[0] as { text: string }).text).toContain('boom')
  })
})

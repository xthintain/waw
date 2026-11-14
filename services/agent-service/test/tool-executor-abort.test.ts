import { describe, expect, it } from 'vitest'
import pino from 'pino'
import { ToolExecutor, raceWithAbort } from '../src/business/tools/surface/tool-executor'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import type { ToolHandler } from '../src/business/tools/surface/tool-registry'

const silentLogger = pino({ level: 'silent' })

describe('raceWithAbort', () => {
  it('signal 已中止时立即拒绝', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(raceWithAbort(new Promise(() => {}), ac.signal)).rejects.toThrow(
      'interrupted by user',
    )
  })

  it('signal 未中止时正常 resolve', async () => {
    const ac = new AbortController()
    await expect(raceWithAbort(Promise.resolve('ok'), ac.signal)).resolves.toBe('ok')
  })
})

describe('ToolExecutor 工具执行中止', () => {
  it('signal 触发时即使 handler 永不 resolve 也立即中断', async () => {
    const registry = new ToolRegistry()
    const neverResolve: ToolHandler = () =>
      new Promise((resolve) => {
        // 永不 resolve，模拟长阻塞工具
        void resolve
      })
    registry.register(
      {
        name: 'blocking_tool',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
      },
      neverResolve,
    )
    const executor = new ToolExecutor(registry, silentLogger)
    const ac = new AbortController()
    const p = executor.call(
      'blocking_tool',
      {},
      {
        requestId: 'r',
        signal: ac.signal,
      },
    )
    ac.abort()
    await expect(p).rejects.toThrow('interrupted by user')
  })
})

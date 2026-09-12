import { describe, expect, it } from 'vitest'
import { runAgent } from './runner.js'
import { createStubLlm } from './stub-llm.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { ToolExecutor } from './tool-executor.js'
import { registerEchoTool } from './tools/echo.js'
import { registerAskHumanTool } from './tools/ask-human.js'
import type { AgentEvent } from '../feed/events.js'

function buildDeps() {
  const registry = new ToolRegistry()
  registerEchoTool(registry)
  registerAskHumanTool(registry)
  const surface = new RunToolSurface(registry)
  const executor = new ToolExecutor(registry, surface)
  return {
    llm: createStubLlm(),
    executor,
    workspaceRoot: process.cwd(),
    systemPrompt: undefined,
    contextTokens: 128_000,
  }
}

async function collect(
  params: Parameters<typeof runAgent>[0],
  deps: ReturnType<typeof buildDeps>,
): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const e of runAgent(params, deps)) out.push(e)
  return out
}

describe('runAgent', () => {
  it('emits run → user → open → text → close → done for a stub turn', async () => {
    const deps = buildDeps()
    const events = await collect(
      {
        prompt: 'hello',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const types = events.map((e) => e.type)
    expect(types[0]).toBe('state')
    expect(types[events.length - 1]).toBe('state')
    const last = events[events.length - 1]
    expect(last).toEqual({ type: 'state', state: 'done' })
  })

  it('executes an echo tool call and feeds the result back', async () => {
    const deps = buildDeps()
    const events = await collect(
      {
        prompt: 'say hi',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const toolBlocks = events.filter((e) => e.type === 'block' && e.block.kind === 'tool')
    expect(toolBlocks.length).toBeGreaterThanOrEqual(1)
  })
})

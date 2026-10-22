import { describe, expect, it } from 'vitest'
import type { LlmMessage, LlmStreamItem } from '@waw/llm-compat'
import { runAgent } from './runner.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { ToolExecutor } from './tool-executor.js'
import { registerEchoTool } from './tools/echo.js'
import { estimateMessageTokens } from './context.js'
import type { LlmProvider } from './llm.js'
import type { AgentEvent } from '../feed/events.js'
import type { RunnerDeps } from './runner.js'
import { createConnectors } from '../core/connectors.js'
import { ModuleRegistry } from '../core/registry.js'
import { compressContextExtractively } from './context-summary.js'

function depsFor(llm: LlmProvider, contextTokens: number, enabled = true): RunnerDeps {
  const registry = new ToolRegistry()
  registerEchoTool(registry)
  const surface = new RunToolSurface(registry)
  const executor = new ToolExecutor(registry, surface)
  const modules = new ModuleRegistry()
  modules.register(
    {
      meta: { id: 'compaction', required: false, summary: 'compaction', needs: ['llm'] },
      api: null,
    },
    enabled,
  )
  const compaction = createConnectors<LlmMessage>({
    registry: modules,
    compaction: {
      compact: () => null,
      extract: (messages, cap, threshold, opts) =>
        compressContextExtractively(messages, {
          thresholdTokens: threshold ?? 0,
          contextLimitTokens: cap,
          hardLimit: opts?.hardLimit,
        }),
      count: () => 0,
    },
  }).compaction
  return {
    llm,
    executor,
    workspaceRoot: process.cwd(),
    contextTokens,
    compaction,
    compactionMode: 'summary',
  }
}

function recordingLlm() {
  const seen: LlmMessage[][] = []
  const llm: LlmProvider = {
    async *stream(messages): AsyncIterable<LlmStreamItem> {
      seen.push(messages.map((m) => ({ ...m })))
      yield { type: 'text', text: 'done' }
    },
  }
  return { llm, seen }
}

async function collect(deps: RunnerDeps, messages: LlmMessage[]): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const e of runAgent(
    {
      prompt: 'continue',
      signal: new AbortController().signal,
      messages,
      tools: () => [],
      workspaceRoot: deps.workspaceRoot,
      onHtl: async () => 'yes',
    },
    deps,
  )) {
    out.push(e)
  }
  return out
}

const bigHistory = (): LlmMessage[] => [
  { role: 'user', content: 'goal '.repeat(200) },
  { role: 'assistant', content: 'working' },
  { role: 'tool', tool_call_id: 't1', content: 'x'.repeat(3_000) },
  { role: 'user', content: 'next '.repeat(100) },
  { role: 'assistant', content: 'ok' },
]

describe('90% hard limit', () => {
  it('compresses in place and continues the same run', async () => {
    const { llm, seen } = recordingLlm()
    // 1000-token window; the history is already over 90%.
    const deps = depsFor(llm, 1_000)
    const messages = bigHistory()
    const before = estimateMessageTokens(messages)
    expect(before).toBeGreaterThan(900)

    const events = await collect(deps, messages)
    const stats = events.find((e) => e.type === 'context_stats' && e.reason === 'hard-limit')
    expect(stats).toBeTruthy()
    expect(estimateMessageTokens(messages)).toBeLessThan(before)
    expect(events.some((e) => e.type === 'state' && e.state === 'done')).toBe(true)
    // The provider saw the compressed array, not the original.
    expect(seen[0] && estimateMessageTokens(seen[0])).toBeLessThan(before)
  })

  it('does not compress when the module is off', async () => {
    const { llm, seen } = recordingLlm()
    const deps = depsFor(llm, 1_000, false)
    const messages = bigHistory()
    const before = estimateMessageTokens(messages)
    const events = await collect(deps, messages)

    expect(events.some((e) => e.type === 'context_stats' && e.reason === 'hard-limit')).toBe(false)
    // `runAgent` appends the prompt, so the array only grows.
    expect(estimateMessageTokens(messages)).toBeGreaterThanOrEqual(before)
    expect(
      messages.some((m) => m.role === 'user' && String(m.content).startsWith('[上下文压缩]')),
    ).toBe(false)
    expect(seen[0] && estimateMessageTokens(seen[0])).toBeGreaterThanOrEqual(before)
  })
})

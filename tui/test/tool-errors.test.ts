/**
 * A tool failure must reach the screen — whichever tool it was.
 *
 * Three ways a tool error used to escape the interface, in ascending order of how
 * bad they were:
 *
 *  1. a handler that THREW came back as `tool aborted`. `raceWithAbort` used the
 *     same handler for fulfil and reject, so a rejected tool promise resolved as
 *     the ABORT result: the message was discarded outright — never logged, never
 *     shown, never given to the model — and a broken tool was indistinguishable
 *     from the user pressing ctrl+c. (Measured, not assumed: the run itself did
 *     survive, which made the lie easy to miss.) The registry IS the documented
 *     extension point, so a third-party handler that throws is not hypothetical.
 *  2. a LONG error was drawn from the TOP. The reason in a stack trace, a compiler
 *     diagnostic or a PowerShell exception is at the END; the head is the generic
 *     preamble. Six lines of preamble and `⋯ 12 more · ctrl+o expand` means the
 *     actual message is one keystroke away from someone who does not know to press
 *     it.
 *  3. an error with NO text drew a bare `✗ err` — a failure with nothing to act on.
 */
import { describe, expect, it } from 'vitest'
import { ToolExecutor } from '../src/agent/tool-executor.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { RunToolSurface } from '../src/agent/tool-surface.js'
import { runAgent } from '../src/agent/runner.js'
import { createEchoLlm } from '../src/agent/echo-llm.js'
import { toolDrawLines } from '../src/stream/tool-row.js'
import { Stream, thinkCtxDefault } from '../src/stream/Stream.js'
import { render } from 'ink-testing-library'
import { createElement } from 'react'
import { runShell } from '../src/agent/run-shell.js'
import type { ToolContext } from '../src/agent/types.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { LlmMessage } from '@waw/llm-compat'
import type { LlmProvider } from '../src/agent/llm.js'

const ctx = (): ToolContext => ({
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: process.cwd(),
})

/** A registry whose `misc::echo` throws — the stub LLM calls exactly that name. */
function throwingEchoRegistry(message = 'spawn ENOENT: no such file or directory') {
  const registry = new ToolRegistry()
  registry.register(
    {
      name: 'misc::echo',
      description: 'echo',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    },
    async () => {
      throw new Error(message)
    },
  )
  return registry
}

describe('a handler that throws is a tool error, not a run failure', () => {
  it('comes back as an isError result instead of rejecting', async () => {
    const registry = throwingEchoRegistry('boom: the tool blew up')
    const executor = new ToolExecutor(registry, new RunToolSurface(registry))
    const res = await executor.call('misc::echo', { text: 'hi' }, ctx())
    expect(res.isError).toBe(true)
    expect(res.content.map((c) => ('text' in c ? c.text : '')).join('')).toContain(
      'boom: the tool blew up',
    )
  })

  it('carries the tool name, so the model knows WHICH one to fix', async () => {
    const registry = throwingEchoRegistry('boom')
    const executor = new ToolExecutor(registry, new RunToolSurface(registry))
    const res = await executor.call('misc::echo', {}, ctx())
    expect(res.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('misc::echo'),
    })
  })

  it('lets the turn continue: an err block, the result fed back, no run failure', async () => {
    // The regression: one bad tool ended the whole turn.
    const registry = throwingEchoRegistry('the disk is full')
    const surface = new RunToolSurface(registry)
    const events: AgentEvent[] = []
    const messages: LlmMessage[] = []
    for await (const e of runAgent(
      {
        prompt: 'say hi',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async () => 'no',
      },
      {
        llm: createEchoLlm(),
        executor: new ToolExecutor(registry, surface),
        workspaceRoot: process.cwd(),
        systemPrompt: undefined,
        contextTokens: 128_000,
      },
    ))
      events.push(e)

    const blocks = events.filter((e) => e.type === 'block').map((e) => e.block)
    const tool = blocks.find(
      (b) => b.kind === 'tool' && (b.status === 'done' || b.status === 'err'),
    )
    expect(tool).toMatchObject({ kind: 'tool', status: 'err' })
    expect(tool && 'output' in tool ? tool.output : '').toContain('the disk is full')
    // The failure is THIS tool's, not the run's.
    const texts = blocks.filter((b) => b.kind === 'text').map((b) => ('text' in b ? b.text : ''))
    expect(texts.join('\n')).not.toContain('run failed')
    // And the model gets the error as the tool result, so it can try something else.
    const toolMsg = messages.filter((m) => m.role === 'tool').at(-1)
    expect(toolMsg && 'content' in toolMsg ? String(toolMsg.content) : '').toContain(
      'the disk is full',
    )
    // The turn still closes cleanly.
    expect(blocks.some((b) => b.kind === 'close')).toBe(true)
  })
})

describe('a shell failure is drawn as a failure, not as JSON', () => {
  /** What `shell::exec` returns for a command that could not find its target. */
  const envelope = (over: Record<string, unknown> = {}) =>
    JSON.stringify(
      {
        exitCode: 1,
        timedOut: false,
        truncated: false,
        stdout: '',
        stderr:
          'Get-ChildItem:\nLine |\n   3 | Get-ChildItem /nope\n找不到路径"D:\\nope"，因为该路径不存在。',
        ...over,
      },
      null,
      2,
    )

  it('draws the exit code and the error lines, not a JSON blob', () => {
    const out = toolDrawLines({ status: 'err', output: envelope() })
    const text = out.lines.join('\n')
    // The reason, on its own line, readable.
    expect(text).toContain('找不到路径"D:\\nope"，因为该路径不存在。')
    expect(text).toContain('exit 1')
    // And none of the envelope survives — no braces, no quoted keys. (Not a
    // check for `\n` as characters: a Windows path in a real error message
    // contains exactly that sequence and must be left alone.)
    expect(text).not.toContain('"exitCode"')
    expect(text).not.toContain('"stderr"')
    expect(text).not.toContain('{')
    // The escaped newlines became real line breaks: each is its own drawn line.
    expect(out.lines).toContain('Line |')
    expect(out.lines).toContain('找不到路径"D:\\nope"，因为该路径不存在。')
  })

  it('puts stderr in front of stdout when the command failed', () => {
    // A chatty stdout must never stand between the reader and the error.
    const out = toolDrawLines({
      status: 'err',
      output: envelope({ stdout: 'lots of output\nmore output' }),
    })
    const text = out.lines.join('\n')
    expect(text.indexOf('找不到路径')).toBeLessThan(text.indexOf('lots of output'))
  })

  it('puts stdout first when the command worked, and still shows stderr', () => {
    const out = toolDrawLines({
      status: 'done',
      output: envelope({ exitCode: 0, stdout: 'the real answer', stderr: 'a warning' }),
    })
    const text = out.lines.join('\n')
    expect(text.indexOf('the real answer')).toBeLessThan(text.indexOf('a warning'))
    expect(text).toContain('exit 0')
  })

  it('says when a command timed out or was cut', () => {
    const text = toolDrawLines({
      status: 'err',
      output: envelope({ exitCode: null, timedOut: true, truncated: true }),
    }).lines.join('\n')
    expect(text).toMatch(/timed out/)
    expect(text).toMatch(/truncated/i)
  })

  it('keeps the error visible even when stdout is enormous', () => {
    // The primary stream gets the budget: an error must not be crowded out by
    // output that does not explain anything.
    const out = toolDrawLines({
      status: 'err',
      output: envelope({ stdout: Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n') }),
    })
    expect(out.lines.join('\n')).toContain('找不到路径')
    expect(out.hidden).toBeGreaterThan(0)
  })

  it('leaves a tool that merely prints JSON alone', () => {
    // Only the shell envelope is reinterpreted; a tool returning its own JSON is
    // drawn as what it returned.
    const out = toolDrawLines({ status: 'done', output: '{"hello": "world"}' })
    expect(out.lines).toEqual(['{"hello": "world"}'])
  })
})

describe('how a failure is drawn', () => {
  const long = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n')

  it('keeps the END of a long error, because that is where the reason is', () => {
    const out = toolDrawLines({ status: 'err', output: long })
    expect(out.where).toBe('tail')
    expect(out.lines.at(-1)).toBe('line 12')
    expect(out.hidden).toBe(6)
  })

  it('keeps the START of a successful result, because that is where the content is', () => {
    const out = toolDrawLines({ status: 'done', output: long })
    expect(out.where).toBe('head')
    expect(out.lines[0]).toBe('line 1')
  })

  it('says something when an error carries no text at all', () => {
    // `✗ err` with nothing under it is a failure the user cannot act on.
    const out = toolDrawLines({ status: 'err', output: '' })
    expect(out.lines).toEqual(['(failed with no message)'])
  })

  it('does not invent a message for a successful empty result', () => {
    expect(toolDrawLines({ status: 'done', output: '' }).lines).toEqual([])
  })

  it('draws the whole thing once expanded, whichever end it kept', () => {
    const out = toolDrawLines({ status: 'err', output: long, expanded: true })
    expect(out.lines).toHaveLength(12)
    expect(out.hidden).toBe(0)
  })
})

describe('end to end: a failing command, all the way to the row', () => {
  it.runIf(process.platform === 'win32')(
    'shows the reason a real pwsh command failed',
    async () => {
      // The whole chain the user hits: a command that fails, the envelope
      // shell::exec builds from it, and what the tool row draws.
      const r = await runShell({
        command: 'Get-ChildItem /definitely/not/here/xyz',
        timeoutMs: 15_000,
      })
      const envelope = JSON.stringify({
        exitCode: r.exitCode,
        timedOut: r.timedOut,
        truncated: r.truncated,
        stdout: r.stdout,
        stderr: r.stderr,
      })
      const { lines } = toolDrawLines({ status: 'err', output: envelope })
      const drawn = lines.join('\n')

      expect(drawn).toContain('exit 1')
      expect(drawn).toMatch(/definitely/)
      // No wire form, no envelope: what is left is the error PowerShell wrote.
      expect(drawn).not.toContain('CLIXML')
      expect(drawn).not.toContain('_x001B_')
      expect(drawn).not.toContain('"exitCode"')

      // And the same text, rendered as the TUI would draw it.
      // A .ts file has no JSX: build the element directly.
      const stream = render(
        createElement(Stream, {
          blocks: [
            {
              kind: 'tool',
              name: 'shell::exec',
              status: 'err',
              note: 'Get-ChildItem …',
              output: envelope,
            },
          ],
          running: false,
          think: thinkCtxDefault,
        }),
      )
      const frame = stream.lastFrame() ?? ''
      stream.unmount()
      expect(frame).toContain('✗')
      expect(frame).toMatch(/definitely/)
      expect(frame).not.toContain('CLIXML')
    },
    20_000,
  )
})

describe('a model that returns nothing is not a successful empty answer', () => {
  /** A provider whose stream yields no items at all — a 200 with an empty body. */
  const silentLlm: LlmProvider = { stream: () => (async function* () {})() }

  it('says so instead of closing as a silent done', async () => {
    // Measured against a real OpenAI-compatible gateway: a wrong model id made it
    // answer 200 with `output: []`, the adapter yielded nothing, and the turn
    // closed `done` with an empty transcript — indistinguishable from a model that
    // simply had nothing to say.
    const registry = new ToolRegistry()
    const events: AgentEvent[] = []
    for await (const e of runAgent(
      {
        prompt: 'hello',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async () => 'no',
      },
      {
        llm: silentLlm,
        executor: new ToolExecutor(registry, new RunToolSurface(registry)),
        workspaceRoot: process.cwd(),
        systemPrompt: undefined,
        contextTokens: 128_000,
      },
    ))
      events.push(e)

    const blocks = events.filter((e) => e.type === 'block').map((e) => e.block)
    const meta = blocks.find((b) => b.kind === 'meta')
    expect(meta).toMatchObject({ kind: 'meta', err: true })
    expect(meta && 'text' in meta ? meta.text : '').toMatch(/没有返回任何内容/)
    // And the diagnostics name what to check, because that is the actionable part.
    expect(meta && 'text' in meta ? meta.text : '').toMatch(/模型 id|wireFormat/)
    // The rail still closes: the CALL succeeded, it just carried nothing.
    expect(blocks.some((b) => b.kind === 'close')).toBe(true)
  })
})

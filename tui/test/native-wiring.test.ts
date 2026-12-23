// End-to-end host wiring: the composition receives a NativeToolPort and the
// registered fs handler actually calls it. The parity tests cover the sidecar
// itself; this covers the option plumbing that can silently drop the port.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createComposition } from '../src/agent/composition.js'
import type { NativeShellJobPort, NativeToolPort } from '../src/agent/desktop-ports/types.js'
import type { LlmProvider } from '../src/agent/llm.js'
import type { RunShellResult, ShellJob } from '../src/agent/run-shell.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { applyNativeToolRuntime } from '../src/agent/tools/desktop/native-runtime.js'
import type { ToolContext } from '../src/agent/types.js'
import { loadConfig } from '../src/config/index.js'
import type { AgentEvent } from '../src/feed/events.js'
import { kernelFeed } from '../src/feed/feed.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-tools-wiring-'))
const real = binary ? new WawTools(binary) : null
const calls: string[] = []
const port: NativeToolPort | undefined = real
  ? {
      available: () => real.available(),
      unavailableReason: () => real.unavailableReason(),
      call: (name, args, opts) => {
        calls.push(name)
        return real.call(name, args, opts)
      },
    }
  : undefined

afterEach(() => {
  delete process.env.WAW_TOOL_RUNTIME
})

afterAll(() => {
  real?.close()
  rmSync(root, { recursive: true, force: true })
  delete process.env.WAW_TOOL_RUNTIME
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await wait(10)
  }
}

function lastUserPrompt(messages: Array<{ role: string; content?: unknown }>): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (msg?.role === 'user') return typeof msg.content === 'string' ? msg.content : ''
  }
  return ''
}

function immediateShellJob(result: RunShellResult): ShellJob {
  const done = Promise.resolve(result)
  return {
    pid: 12345,
    done,
    foreground: done,
    settled: true,
    detached: false,
    onOutput: () => () => {},
    tail: () => ({
      stdout: result.stdout,
      stderr: result.stderr,
      truncated: false,
      totalOut: result.stdout.length,
      totalErr: result.stderr.length,
    }),
    detach: () => {},
    kill: () => {},
  }
}

describe.skipIf(!binary)('Rust runtime composition wiring', () => {
  it('routes fs and misc calls through the port by default', async () => {
    delete process.env.WAW_TOOL_RUNTIME
    const composition = createComposition(
      { ...loadConfig(), workspaceRoot: root },
      { mode: 'desktop', ...(port ? { nativeTools: port } : {}) },
    )
    const ctx: ToolContext = {
      requestId: 'wiring',
      signal: new AbortController().signal,
      workspaceRoot: root,
    }
    try {
      await composition.registry
        .get('fs::write_file')
        ?.handler({ path: 'wired.txt', content: 'ok' }, ctx)
      const read = await composition.registry
        .get('fs::read_file')
        ?.handler({ path: 'wired.txt' }, ctx)
      expect(read?.content[0]?.type === 'text' ? read.content[0].text : '').toContain('"ok"')
      const calc = await composition.registry
        .get('misc::calc')
        ?.handler({ a: 6, op: 'mul', b: 7 }, ctx)
      expect(calc?.content[0]?.type === 'text' ? calc.content[0].text : '').toBe('42')
      expect(calls).toContain('fs::write_file')
      expect(calls).toContain('fs::read_file')
      expect(calls).toContain('misc::calc')
    } finally {
      composition.bundled.dispose()
    }
  })

  it('registers workspaceRoot with real WawTools and rejects unauthorized roots', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const allowedDir = mkdtempSync(join(tmpdir(), 'waw-wiring-allowed-'))
    const deniedDir = mkdtempSync(join(tmpdir(), 'waw-wiring-denied-'))
    const realScoped = new WawTools(binary)
    const composition = createComposition(
      { ...loadConfig(), workspaceRoot: allowedDir },
      { mode: 'desktop', nativeTools: realScoped },
    )
    const ctx: ToolContext = {
      requestId: 'wiring-roots',
      signal: new AbortController().signal,
      workspaceRoot: allowedDir,
    }
    try {
      const ok = await composition.registry
        .get('fs::write_file')
        ?.handler({ path: 'allowed.txt', content: 'ok' }, ctx)
      expect(ok?.isError).not.toBe(true)

      const denied = await realScoped.call(
        'fs::stat_path',
        { path: '.' },
        { workspaceRoot: deniedDir },
      )
      expect(denied.isError).toBe(true)
      const deniedText = denied.content.find((b) => b.type === 'text')?.text ?? ''
      expect(deniedText).toContain('workspaceRoot not in allowed roots')

      await expect(
        realScoped.request('shell.start', { command: 'echo blocked', cwd: deniedDir }),
      ).rejects.toThrow(/cwd not in allowed roots/)
    } finally {
      realScoped.close()
      composition.bundled.dispose()
      rmSync(allowedDir, { recursive: true, force: true })
      rmSync(deniedDir, { recursive: true, force: true })
    }
  })
})

describe('TS host wiring (mock ports)', () => {
  it('kernelFeed forwards nativeShell into shell::exec in rust mode', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const dir = mkdtempSync(join(tmpdir(), 'waw-wiring-shell-'))
    const configDir = join(dir, 'cfg')
    const workspaceRoot = join(dir, 'ws')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workspaceRoot, { recursive: true })
    const spawn = vi.fn(() =>
      immediateShellJob({
        stdout: 'mock-native-shell',
        stderr: '',
        exitCode: 0,
        timedOut: false,
        truncated: false,
      }),
    )
    const nativeShell: NativeShellJobPort = {
      available: () => true,
      spawn,
    }
    const llm: LlmProvider = {
      wireFormat: () => 'openai_chat',
      async *stream(messages) {
        if (!messages.some((m) => m.role === 'tool')) {
          yield {
            type: 'tool_call',
            tool: 'shell::exec',
            args: { command: 'echo hello', description: '测试原生 shell 转发' },
            callId: 'sh-1',
          }
          yield { type: 'finish', end: 'done', stopReason: 'tool_calls' }
        } else {
          yield { type: 'text', text: 'shell done' }
          yield { type: 'finish', end: 'done', stopReason: 'stop' }
        }
      },
    }
    const feed = kernelFeed(
      {
        ...loadConfig(),
        configDir,
        workspaceRoot,
        shellPolicy: { whitelist: ['echo *'], blacklist: [] },
      },
      { mode: 'desktop', nativeShell, llm },
    )
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    try {
      feed.run('run shell')
      await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
      expect(spawn).toHaveBeenCalledTimes(1)
      expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ command: 'echo hello' }))
    } finally {
      await feed.dispose?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('routes plan_updated and goal_updated to the calling session even when another session is active', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const dir = mkdtempSync(join(tmpdir(), 'waw-wiring-dual-'))
    const configDir = join(dir, 'cfg')
    const workspaceRoot = join(dir, 'ws')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workspaceRoot, { recursive: true })
    const nativeTools: NativeToolPort = {
      available: () => true,
      unavailableReason: () => '',
      call: async (name, args, opts) => {
        if (name === 'cmd::plan::create') {
          const sid =
            typeof opts.sessionId === 'string' && opts.sessionId
              ? opts.sessionId
              : String(args.__sessionId ?? 'current')
          const plan = {
            version: 1,
            id: 'plan-1',
            sessionId: sid,
            objective: 'verify routing',
            status: 'active',
            planDir: `.waw/plans/${sid}`,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            todos: [],
          }
          mkdirSync(join(workspaceRoot, '.waw', 'plans'), { recursive: true })
          writeFileSync(
            join(workspaceRoot, '.waw', 'plans', `${sid}.json`),
            JSON.stringify(plan),
            'utf8',
          )
          return { content: [{ type: 'text', text: JSON.stringify({ plan }) }], isError: false }
        }
        if (name === 'cmd::goal::update') {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  goal: {
                    objective: 'verify goal routing',
                    status: 'awaiting_confirm',
                    startedAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                    tokensUsed: 0,
                    timeUsedSeconds: 0,
                    iterationCount: 0,
                  },
                }),
              },
            ],
            isError: false,
          }
        }
        return { content: [{ type: 'text', text: '{}' }], isError: false }
      },
    }
    const llm: LlmProvider = {
      wireFormat: () => 'openai_chat',
      async *stream(messages) {
        const prompt = lastUserPrompt(messages)
        if (prompt === 'activate-a' || messages.some((m) => m.role === 'tool')) {
          yield { type: 'text', text: 'ok' }
          yield { type: 'finish', end: 'done', stopReason: 'stop' }
          return
        }
        yield {
          type: 'tool_call',
          tool: 'cmd::plan::create',
          args: { objective: 'verify routing', description: '创建测试计划' },
          callId: 'p-1',
        }
        yield {
          type: 'tool_call',
          tool: 'cmd::goal::update',
          args: { objective: 'verify goal routing', description: '更新测试目标' },
          callId: 'g-1',
        }
        yield { type: 'finish', end: 'done', stopReason: 'tool_calls' }
      },
    }
    const feed = kernelFeed(
      { ...loadConfig(), configDir, workspaceRoot },
      { mode: 'desktop', nativeTools, llm },
    )
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    try {
      feed.run('activate-a', { sessionId: 'session-a' })
      await waitFor(() =>
        events.some((e) => e.type === 'state' && e.state === 'done' && e.sessionId === 'session-a'),
      )
      await waitFor(() => existsSync(join(configDir, 'sessions', 'session-a.jsonl')))
      await feed.session('session-a')
      expect(feed.currentSessionId?.()).toBe('session-a')

      feed.run('run-b', { sessionId: 'session-b' })
      await waitFor(() =>
        events.some((e) => e.type === 'state' && e.state === 'done' && e.sessionId === 'session-b'),
      )

      const planEvents = events.filter((e) => e.type === 'plan_updated')
      const goalEvents = events.filter((e) => e.type === 'goal_updated')
      expect(planEvents.length).toBeGreaterThanOrEqual(1)
      expect(goalEvents.length).toBeGreaterThanOrEqual(1)
      expect(planEvents.every((e) => e.sessionId === 'session-b')).toBe(true)
      expect(goalEvents.every((e) => e.sessionId === 'session-b')).toBe(true)
    } finally {
      await feed.dispose?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes __templatesDir pointing to spec-template.md for spec::* native calls', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const dir = mkdtempSync(join(tmpdir(), 'waw-wiring-spec-'))
    let capturedArgs: Record<string, unknown> | undefined
    let capturedHost: Record<string, unknown> | undefined
    const nativeTools: NativeToolPort = {
      available: () => true,
      unavailableReason: () => '',
      call: async (_name, args, opts) => {
        capturedArgs = args
        capturedHost = opts.host
        return { content: [{ type: 'text', text: '{}' }], isError: false }
      },
    }
    const composition = createComposition(
      { ...loadConfig(), workspaceRoot: dir },
      { mode: 'desktop', nativeTools },
    )
    const ctx: ToolContext = {
      requestId: 'spec-wiring',
      signal: new AbortController().signal,
      workspaceRoot: dir,
      sessionId: 'spec-s1',
    }
    try {
      await composition.registry.get('spec::index')?.handler({}, ctx)
      const templatesDir = capturedArgs?.__templatesDir
      expect(typeof templatesDir).toBe('string')
      expect(capturedHost?.templatesDir).toBe(templatesDir)
      expect(existsSync(join(templatesDir as string, 'spec-template.md'))).toBe(true)
    } finally {
      composition.bundled.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('falls back to the original TS handler when hostFor returns fallbackTs: true in rust mode', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = new ToolRegistry()
    const tsHandler = vi.fn(async () => ({
      content: [{ type: 'text' as const, text: 'from-ts-fallback' }],
      isError: false,
    }))
    registry.register(
      {
        name: 'spec::index',
        description: 'test spec index',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
        category: 'spec',
      },
      tsHandler,
    )
    const call = vi.fn(async () => ({
      content: [{ type: 'text' as const, text: 'from-rust' }],
      isError: false,
    }))
    const nativeTools: NativeToolPort = {
      available: () => true,
      unavailableReason: () => '',
      call,
    }
    applyNativeToolRuntime(
      registry,
      nativeTools,
      () => '/trusted/root',
      () => ({ fallbackTs: true }),
    )
    const result = await registry.get('spec::index')?.handler(
      {},
      {
        requestId: 'fallback-ts',
        signal: new AbortController().signal,
        workspaceRoot: '/trusted/root',
      },
    )
    expect(tsHandler).toHaveBeenCalledTimes(1)
    expect(call).not.toHaveBeenCalled()
    expect(result?.content[0]?.type === 'text' ? result.content[0].text : '').toBe(
      'from-ts-fallback',
    )
  })
})

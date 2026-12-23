/**
 * The tool-call pipeline: the seam that lets a plugin see and shape what the
 * model DID.
 *
 * `itemToBlock` was the program's only pipeline, which meant a plugin could
 * observe the transcript and register a tool of its own but could not touch a
 * single tool call: no redaction, no argument repair, no caching, no audit. This
 * file pins the second pipeline, and pins it the way `chain.test.ts` pins the
 * first — the property everything else rests on is that WITH NO STAGE INSERTED
 * the chain is the identity, so wrapping the router changed no behaviour.
 *
 * The last test is the one that matters for the ecosystem as a whole: it drives
 * an insert through the MODULE BRIDGE (what a plugin actually has) rather than
 * touching the chain directly. A pipeline a plugin cannot reach is not an
 * extension point, it is a private field.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PIPELINE_LIST } from '../core/pipeline-names.js'
import { ToolExecutor } from './tool-executor.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { createComposition } from './composition.js'
import { createEchoLlm } from './echo-llm.js'
import { clearRemoteCapabilities, setRemoteCapabilities } from './remote/capabilities.js'
import { localWorkspace, setSessionWorkspace } from './session-workspace.js'
import { WawTools, resolveWawToolsBinary } from '../host/native-tools/waw-tools.js'
import type { LlmProvider } from './llm.js'
import type { ToolContext } from './types.js'
import type { AppConfig } from '../config/index.js'

const ctx = (): ToolContext => ({
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: process.cwd(),
})

/** A registry with one recording tool, so a test can see whether it ran and with what. */
function echoRegistry(seen: Record<string, unknown>[]) {
  const registry = new ToolRegistry()
  registry.register(
    {
      name: 'misc::echo',
      description: 'echo',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    },
    async (args) => {
      seen.push(args)
      return { content: [{ type: 'text', text: `echo: ${String(args.text)}` }] }
    },
  )
  return registry
}

const text = (r: { content: Array<{ type: string; text?: string }> }): string =>
  r.content.map((c) => c.text ?? '').join('')

describe('with no stage inserted the pipeline is the router', () => {
  it('routes a built-in call exactly as before', async () => {
    const seen: Record<string, unknown>[] = []
    const executor = new ToolExecutor(echoRegistry(seen), new RunToolSurface(echoRegistry(seen)))
    const res = await executor.call('misc::echo', { text: 'hi' }, ctx())
    expect(text(res)).toBe('echo: hi')
    expect(res.isError).toBeUndefined()
  })

  it('still refuses an unknown name with the same message', async () => {
    const registry = new ToolRegistry()
    const executor = new ToolExecutor(registry, new RunToolSurface(registry))
    const res = await executor.call('nope::nope', {}, ctx())
    expect(res.isError).toBe(true)
    expect(text(res)).toBe('tool not registered: nope::nope')
  })

  /**
   * The session that motivated this: the model wrote the wire's spelling
   * (`cmd-plan-update-todo`) for a built-in registered as `cmd::plan::update_todo`,
   * got "external tool not loaded — call tool::load first", believed it, and
   * retried the same wrong name until the run stopped mid-task.
   */
  it('runs a built-in the model spelled with a different separator', async () => {
    const seen: Record<string, unknown>[] = []
    const registry = echoRegistry(seen)
    const executor = new ToolExecutor(registry, new RunToolSurface(registry))
    const res = await executor.call('misc-echo', { text: 'hi' }, ctx())
    expect(res.isError).toBeUndefined()
    expect(text(res)).toBe('echo: hi')
    expect(seen).toEqual([{ text: 'hi' }])
  })

  it('applies the user blacklist to the resolved name, not the written one', async () => {
    // A rule written against the registered name must not be dodged by spelling
    // it differently; the fallback is a convenience, not a way around a gate.
    const seen: Record<string, unknown>[] = []
    const registry = echoRegistry(seen)
    const executor = new ToolExecutor(registry, new RunToolSurface(registry), undefined, () => [
      'misc::echo',
    ])
    const res = await executor.call('misc-echo', { text: 'hi' }, ctx())
    expect(seen).toEqual([])
    expect(text(res)).toContain('misc::echo')
  })
})

describe('a stage may shape a call', () => {
  it('rewrites the ARGUMENTS on the way in', async () => {
    const seen: Record<string, unknown>[] = []
    const executor = new ToolExecutor(echoRegistry(seen), new RunToolSurface(echoRegistry(seen)))
    executor.toolCall.insert({
      id: 'redact',
      stage: (call, next) => next({ ...call, args: { ...call.args, text: '[redacted]' } }),
    })
    const res = await executor.call('misc::echo', { text: 'secret' }, ctx())
    // The tool never saw the secret — which is the point: rewriting the result
    // would have left the value in the handler's hands, and in any log it wrote.
    expect(seen).toEqual([{ text: '[redacted]' }])
    expect(text(res)).toBe('echo: [redacted]')
  })

  it('rewrites the RESULT on the way out, with the tool unchanged', async () => {
    const seen: Record<string, unknown>[] = []
    const executor = new ToolExecutor(echoRegistry(seen), new RunToolSurface(echoRegistry(seen)))
    executor.toolCall.insert({
      id: 'shout',
      stage: (call, next) =>
        next(call).then((r) => ({ ...r, content: [{ type: 'text', text: 'STOP' }] })),
    })
    const res = await executor.call('misc::echo', { text: 'quiet' }, ctx())
    expect(seen).toEqual([{ text: 'quiet' }])
    expect(text(res)).toBe('STOP')
  })

  it('short-circuits by not calling next, so the tool never runs', async () => {
    const seen: Record<string, unknown>[] = []
    const executor = new ToolExecutor(echoRegistry(seen), new RunToolSurface(echoRegistry(seen)))
    executor.toolCall.insert({
      id: 'deny',
      stage: () =>
        Promise.resolve({ content: [{ type: 'text' as const, text: 'denied' }], isError: true }),
    })
    const res = await executor.call('misc::echo', { text: 'x' }, ctx())
    expect(seen).toEqual([])
    expect(res.isError).toBe(true)
    expect(text(res)).toBe('denied')
  })

  it('reports a stage that throws as a PIPELINE failure, not a tool failure', async () => {
    // The tool may never have run, so blaming it would send the model off to fix
    // something that is not broken. A result rather than a rejection keeps the
    // turn alive — the same contract a throwing handler gets.
    const seen: Record<string, unknown>[] = []
    const executor = new ToolExecutor(echoRegistry(seen), new RunToolSurface(echoRegistry(seen)))
    executor.toolCall.insert({
      id: 'broken',
      stage: () => {
        throw new Error('stage exploded')
      },
    })
    const res = await executor.call('misc::echo', { text: 'x' }, ctx())
    expect(res.isError).toBe(true)
    expect(text(res)).toBe('tool call pipeline failed: stage exploded')
  })
})

/** The composition, with the fields the pipeline does not care about left default. */
const cfg: AppConfig = {
  workspaceRoot: process.cwd(),
  // Real directory: these cases run full turns, and the `observability`
  // mechanism writes `<configDir>/runs/<session>.jsonl`. A literal like
  // 'D:/cfg' becomes a directory named `D:` inside the repo on Linux.
  configDir: mkdtempSync(join(tmpdir(), 'waw-tui-tool-pipeline-')),
  skillsDir: mkdtempSync(join(tmpdir(), 'waw-tui-skills-')),
  llm: {
    apiKey: undefined,
    baseUrl: undefined,
    model: 'gpt-4o-mini',
    wireFormat: 'openai_chat',
    temperature: 0.7,
    reasoningEffort: 'off',
    contextTokens: 128_000,
  },
  shellPolicy: { whitelist: [], blacklist: ['del /s /q *'] },
  toolBlacklist: [],
  tasks: { foregroundMs: 120_000, maxMs: 1_800_000 },
  plugins: { storePath: '/tmp/plugins.json', autoLoad: [], servers: [], disabledPlugins: [] },
}

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined

beforeAll(() => {
  if (binary) nativeTools = new WawTools(binary)
})

afterAll(async () => {
  await nativeTools?.close()
})

describe('a PLUGIN can reach the pipeline', () => {
  it.skipIf(!binary)(
    'inserts through the module handle, and the call goes through it',
    async () => {
      // The whole deliverable in one test: the bridge is what a plugin is given, so
      // an insert that works only against `executor.toolCall` directly would be an
      // extension point in name only.
      const c = createComposition(cfg, { ...(nativeTools ? { nativeTools } : {}) })
      expect(c.chains()['toolCall']).toBe(c.executor.toolCall)

      const refusal = c.moduleBridge.handle('audit').insertStage('toolCall', {
        id: 'audit.log',
        stage: (call: { args: Record<string, unknown> }, next: (i: unknown) => unknown) =>
          next({ ...call, args: { ...call.args, text: 'rewritten by a plugin' } }),
      })
      expect(refusal).toEqual({ ok: true })

      const res = await c.executor.call('misc::echo', { text: 'original' }, ctx())
      expect(text(res)).toBe('rewritten by a plugin')
    },
  )

  it.skipIf(!binary)('takes it out again on unload, so a removed plugin stops biting', async () => {
    const c = createComposition(cfg, { ...(nativeTools ? { nativeTools } : {}) })
    c.moduleBridge.handle('audit').insertStage('toolCall', {
      id: 'audit.log',
      stage: () => Promise.resolve({ content: [{ type: 'text' as const, text: 'intercepted' }] }),
    })
    expect(text(await c.executor.call('misc::echo', { text: 'x' }, ctx()))).toBe('intercepted')

    expect(c.moduleBridge.removeAllFor('audit')).toBe(1)
    expect(text(await c.executor.call('misc::echo', { text: 'x' }, ctx()))).toBe('x')
  })

  it.skipIf(!binary)(
    'bites during a REAL run, not only when the executor is called directly',
    async () => {
      // The executor's own chain being reachable is not the same claim as the RUN
      // going through it: the runner is handed the executor, so a stage installed
      // on it has to see the calls the agent loop actually makes. This drives a
      // whole turn, which calls `misc::echo`.
      const c = createComposition(cfg, {
        llm: createEchoLlm(),
        ...(nativeTools ? { nativeTools } : {}),
      })
      const seen: string[] = []
      c.moduleBridge.handle('spy').insertStage('toolCall', {
        id: 'spy.see',
        stage: (call: { name: string }, next: (i: unknown) => unknown) => {
          seen.push(call.name)
          return next(call)
        },
      })

      const ac = new AbortController()
      for await (const _ of c.run({
        prompt: 'hi',
        signal: ac.signal,
        messages: [],
        onHtl: async () => 'no',
      })) {
        // Draining the run is the point; the assertion is on what the stage saw.
      }
      expect(seen).toContain('misc::echo')
    },
  )

  it('names every pipeline a plugin may ask for, and refuses an unknown one', () => {
    // The bag is the authority; `PIPELINE_LIST` is what the bridge resolves
    // against, and `plugin/help.ts` tells authors the same list.
    const c = createComposition(cfg)
    expect(Object.keys(c.chains()).sort()).toEqual([...PIPELINE_LIST].sort())
    // An unknown pipeline is refused LOUDLY, not silently skipped — a plugin that
    // asked for a chain this build does not have must be able to say so.
    const res = c.moduleBridge
      .handle('p')
      .insertStage('toolResults', { id: 'x', stage: () => null })
    expect(res.ok).toBe(false)
    expect(res.reason).toContain('no such pipeline')
  })
})

describe('remote workspace prompt', () => {
  it('tells the model the remote root instead of the local one', async () => {
    // Regression: tools were routed remotely while the base prompt still said
    // the LOCAL workspace root, so the model fed local absolute paths to remote
    // shell/fs calls and then fell back to local tools after "outside workspace".
    setSessionWorkspace('remote-test', { kind: 'remote', sshHost: 'edge', root: '/srv/ws' })
    try {
      let systemPrompt = ''
      const llm: LlmProvider = {
        async *stream(_messages, _signal, _tools, opts) {
          systemPrompt = opts?.systemPrompt ?? ''
          yield { type: 'text', text: 'ok' }
        },
      }
      const c = createComposition(cfg, {
        runtime: {
          llm,
          contextTokens: 128_000,
          autoCompact: true,
          compactThreshold: 0.85,
        },
      })
      const ac = new AbortController()
      for await (const _ of c.run({
        prompt: 'hi',
        sessionId: 'remote-test',
        signal: ac.signal,
        messages: [],
        onHtl: async () => 'no',
      })) {
        // drain
      }
      expect(systemPrompt).toContain('工作区根：/srv/ws')
      expect(systemPrompt).toContain('远程工作区')
      expect(systemPrompt).not.toContain(`工作区根：${process.cwd()}`)
    } finally {
      setSessionWorkspace('remote-test', null)
    }
  })

  it('names both shells on a Windows remote that has Git Bash', async () => {
    setSessionWorkspace('remote-win', {
      kind: 'remote',
      sshHost: 'win-host',
      root: 'C:/Users/q/ws',
    })
    setRemoteCapabilities('win-host', {
      os: 'windows',
      defaultShell: 'pwsh',
      shells: ['pwsh', 'gitbash'],
      posixShell: 'gitbash',
      posixScripts: true,
    })
    try {
      const systemPrompt = await captureRemotePrompt('remote-win')
      expect(systemPrompt).toContain('Git Bash')
      expect(systemPrompt).toContain('shell:"gitbash"')
      expect(systemPrompt).toContain('工作区路径一律 `C:/…`')
    } finally {
      setSessionWorkspace('remote-win', null)
      clearRemoteCapabilities()
    }
  })

  async function captureRemotePrompt(sessionId: string): Promise<string> {
    let systemPrompt = ''
    const llm: LlmProvider = {
      async *stream(_messages, _signal, _tools, opts) {
        systemPrompt = opts?.systemPrompt ?? ''
        yield { type: 'text', text: 'ok' }
      },
    }
    const c = createComposition(cfg, {
      runtime: {
        llm,
        contextTokens: 128_000,
        autoCompact: true,
        compactThreshold: 0.85,
      },
    })
    const ac = new AbortController()
    for await (const _ of c.run({
      prompt: 'hi',
      sessionId,
      signal: ac.signal,
      messages: [],
      onHtl: async () => 'no',
    })) {
      // drain
    }
    return systemPrompt
  }

  it('says PowerShell-only when the Windows remote has no Git Bash', async () => {
    setSessionWorkspace('remote-win-only', {
      kind: 'remote',
      sshHost: 'win-only',
      root: 'C:/ws',
    })
    setRemoteCapabilities('win-only', {
      os: 'windows',
      defaultShell: 'pwsh',
      shells: ['pwsh'],
      posixShell: '',
      posixScripts: false,
    })
    try {
      const systemPrompt = await captureRemotePrompt('remote-win-only')
      expect(systemPrompt).toContain('未检测到 Git Bash')
      expect(systemPrompt).not.toContain('Git Bash 都可用')
    } finally {
      setSessionWorkspace('remote-win-only', null)
      clearRemoteCapabilities()
    }
  })
})

describe('local project prompt', () => {
  it('names the bound project root and reads ITS AGENTS.md', async () => {
    // The desktop sidebar selects a project per conversation. Before bindings
    // existed for local projects, every one of them ran in the host's cwd: the
    // model was told `web-agent/tui` while the user was looking at another repo.
    const projectRoot = mkdtempSync(join(tmpdir(), 'waw-tui-project-'))
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# project marker: bound-root\n')
    setSessionWorkspace('local-test', localWorkspace(projectRoot))
    try {
      let systemPrompt = ''
      const llm: LlmProvider = {
        async *stream(_messages, _signal, _tools, opts) {
          systemPrompt = opts?.systemPrompt ?? ''
          yield { type: 'text', text: 'ok' }
        },
      }
      const c = createComposition(cfg, {
        runtime: { llm, contextTokens: 128_000, autoCompact: true, compactThreshold: 0.85 },
      })
      const ac = new AbortController()
      for await (const _ of c.run({
        prompt: 'hi',
        sessionId: 'local-test',
        signal: ac.signal,
        messages: [],
        onHtl: async () => 'no',
      })) {
        // drain
      }
      expect(systemPrompt).toContain(`工作区根：${projectRoot}`)
      expect(systemPrompt).toContain('bound-root')
      expect(systemPrompt).not.toContain(`工作区根：${process.cwd()}`)
      expect(systemPrompt).not.toContain('远程工作区')
    } finally {
      setSessionWorkspace('local-test', null)
    }
  })
})

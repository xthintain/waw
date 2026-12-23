// The budget path is the reason the native job exists: a command that outlives
// the foreground wait must become a task, not be killed by the sidecar.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { CallToolResult, ToolContext } from '../types.js'
import { createShellExecHandler } from './shell-exec.js'
import { registerDesktopShellTools } from './desktop/shell.js'
import { ToolRegistry } from '../tool-registry.js'
import type { DesktopToolPorts } from '../desktop-ports/types.js'
import { TaskRegistry } from '../task-registry.js'
import { WawTools, resolveWawToolsBinary } from '../../host/native-tools/waw-tools.js'
import { WawToolsShellJobs } from '../../host/native-tools/native-shell-job.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-native-budget-'))
const client = binary ? new WawTools(binary) : null
const jobs = client ? new WawToolsShellJobs(client) : null

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

function context(): ToolContext {
  return {
    requestId: 'native-budget',
    signal: new AbortController().signal,
    workspaceRoot: root,
  }
}

function desktopPorts(tasks: TaskRegistry): DesktopToolPorts {
  return {
    config: { tasks: { foregroundMs: 120 }, workspaceRoot: root },
    workspaceRoot: root,
    rootFor: () => root,
    configDir: root,
    shellPolicy: { whitelist: [], blacklist: [] },
    plugins: {} as never,
    session: {
      getId: () => null,
      setTitle: () => undefined,
      getTitle: () => '',
    },
    shellProxy: {
      get: () => ({ url: null, noProxy: null }),
      set: () => undefined,
    },
    disables: {
      list: () => [],
      disable: () => undefined,
      enable: () => undefined,
    },
    shellCommands: {
      list: () => [],
      register: () => undefined,
    },
    models: { list: () => [] },
    tasks,
    nativeShell: jobs!,
  } as unknown as DesktopToolPorts
}

function text(result: CallToolResult): string {
  return result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

async function until(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

describe.skipIf(!binary || !jobs || process.platform === 'win32')(
  'shell::exec native budget (POSIX)',
  () => {
    it('returns a task on the deadline and keeps the process running', async () => {
      const tasks = new TaskRegistry({ dir: join(root, 'tasks'), maxRuntimeMs: 0 })
      const handler = createShellExecHandler(
        { whitelist: [], blacklist: [] },
        {
          tasks,
          foregroundMs: 120,
          spawnJob: (options) => jobs!.spawn(options),
        },
      )
      const result = await handler(
        { command: "printf 'first\\n'; sleep 0.5; printf 'second\\n'" },
        context(),
      )
      expect(result.isError).toBe(false)
      const payload = JSON.parse(text(result)) as { task?: { id: string }; foregroundMs?: number }
      expect(payload.task?.id).toMatch(/^task-/)
      expect(payload.foregroundMs).toBe(120)

      const id = payload.task!.id
      await until(async () => {
        const output = await tasks.output(id)
        return output?.stdout.includes('second') === true
      })
      tasks.dispose()
    })

    it('runs a short command in the foreground', async () => {
      const tasks = new TaskRegistry({ dir: join(root, 'tasks-short'), maxRuntimeMs: 0 })
      const handler = createShellExecHandler(
        { whitelist: [], blacklist: [] },
        {
          tasks,
          foregroundMs: 2_000,
          spawnJob: (options) => jobs!.spawn(options),
        },
      )
      const result = await handler({ command: "printf 'quick\\n'" }, context())
      expect(result.isError).toBe(false)
      const payload = JSON.parse(text(result)) as { stdout?: string; task?: unknown }
      expect(payload.stdout).toBe('quick')
      expect(payload.task).toBeUndefined()
      tasks.dispose()
    })

    it('selects the native job through registerDesktopShellTools in rust mode', async () => {
      const previous = process.env.WAW_TOOL_RUNTIME
      process.env.WAW_TOOL_RUNTIME = 'rust'
      const tasks = new TaskRegistry({ dir: join(root, 'tasks-wired'), maxRuntimeMs: 0 })
      const spawnSpy = vi.spyOn(jobs!, 'spawn')
      try {
        const registry = new ToolRegistry()
        registerDesktopShellTools(registry, desktopPorts(tasks))
        const handler = registry.get('shell::exec')?.handler
        if (!handler) throw new Error('shell::exec not registered')
        const result = await handler(
          { command: "printf 'wired\\n'; sleep 0.5; printf 'done\\n'" },
          context(),
        )
        expect(spawnSpy).toHaveBeenCalledTimes(1)
        expect(result.isError).toBe(false)
        const payload = JSON.parse(text(result)) as { task?: { id: string } }
        expect(payload.task?.id).toMatch(/^task-/)
        await until(async () => {
          const output = await tasks.output(payload.task!.id)
          return output?.stdout.includes('done') === true
        })
      } finally {
        spawnSpy.mockRestore()
        if (previous == null) delete process.env.WAW_TOOL_RUNTIME
        else process.env.WAW_TOOL_RUNTIME = previous
        tasks.dispose()
      }
    })
  },
)

describe('registerDesktopShellTools allowedRoots wiring', () => {
  it('registers the trusted root (never args.cwd) and selects nativeShell in rust mode', async () => {
    const previous = process.env.WAW_TOOL_RUNTIME
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const subDir = join(root, 'sub')
    mkdirSync(subDir, { recursive: true })
    const tasks = new TaskRegistry({ dir: join(root, 'tasks-allow-root'), maxRuntimeMs: 0 })
    const allowRoot = vi.fn(async () => {})
    const done = Promise.resolve({
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      timedOut: false,
      truncated: false,
    })
    const spawn = vi.fn(() => ({
      pid: 42,
      done,
      foreground: done,
      settled: true,
      detached: false,
      onOutput: () => () => {},
      tail: () => ({ stdout: 'ok', stderr: '', truncated: false, totalOut: 2, totalErr: 0 }),
      detach: () => {},
      kill: () => {},
    }))
    try {
      const registry = new ToolRegistry()
      const ports = {
        ...desktopPorts(tasks),
        nativeShell: { available: () => true, spawn },
        nativeTools: {
          available: () => true,
          unavailableReason: () => '',
          call: vi.fn(),
          allowRoot,
        },
      } as unknown as DesktopToolPorts
      registerDesktopShellTools(registry, ports)
      const handler = registry.get('shell::exec')?.handler
      if (!handler) throw new Error('shell::exec not registered')
      const result = await handler({ command: 'echo ok', cwd: 'sub' }, context())
      expect(result.isError).toBe(false)
      expect(allowRoot).toHaveBeenCalledTimes(1)
      expect(allowRoot).toHaveBeenCalledWith(root)
      expect(spawn).toHaveBeenCalledTimes(1)
    } finally {
      if (previous == null) delete process.env.WAW_TOOL_RUNTIME
      else process.env.WAW_TOOL_RUNTIME = previous
      tasks.dispose()
    }
  })

  it('fails closed without spawning when allowRoot rejects', async () => {
    const previous = process.env.WAW_TOOL_RUNTIME
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const tasks = new TaskRegistry({ dir: join(root, 'tasks-allow-deny'), maxRuntimeMs: 0 })
    const allowRoot = vi.fn(async () => {
      throw new Error('root rejected')
    })
    const spawn = vi.fn()
    try {
      const registry = new ToolRegistry()
      const ports = {
        ...desktopPorts(tasks),
        nativeShell: { available: () => true, spawn },
        nativeTools: {
          available: () => true,
          unavailableReason: () => '',
          call: vi.fn(),
          allowRoot,
        },
      } as unknown as DesktopToolPorts
      registerDesktopShellTools(registry, ports)
      const handler = registry.get('shell::exec')?.handler
      if (!handler) throw new Error('shell::exec not registered')
      const result = await handler({ command: 'echo ok' }, context())
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('root rejected')
      expect(spawn).not.toHaveBeenCalled()
    } finally {
      if (previous == null) delete process.env.WAW_TOOL_RUNTIME
      else process.env.WAW_TOOL_RUNTIME = previous
      tasks.dispose()
    }
  })
})

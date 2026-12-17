// SEC-014: a conversation bound to a remote workspace must never fall back to
// local execution through shell::exec's proxy branch or shell::register's
// template tools.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../../types.js'
import { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { clearSessionWorkspaces, setSessionWorkspace } from '../../session-workspace.js'
import { registerDesktopShellTools } from './shell.js'

const dirs: string[] = []
let proxy = { url: null as string | null, noProxy: null as string | null }

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-shell-remote-'))
  dirs.push(dir)
  return dir
}

function portsFor(root: string): DesktopToolPorts {
  return {
    config: { workspaceRoot: root },
    workspaceRoot: root,
    rootFor: () => root,
    configDir: root,
    shellPolicy: { whitelist: [], blacklist: [] },
    plugins: {} as never,
    session: { getId: () => null, setTitle: () => undefined, getTitle: () => '' },
    shellProxy: {
      get: () => ({ ...proxy }),
      set: (value: { url: string | null; noProxy?: string | null }) => {
        proxy = { url: value.url, noProxy: value.noProxy ?? null }
      },
    },
    disables: { list: () => [], disable: () => undefined, enable: () => undefined },
    shellCommands: { list: () => [], register: () => undefined },
    models: { list: () => [] },
  } as unknown as DesktopToolPorts
}

function context(sessionId: string, root: string): ToolContext {
  return {
    requestId: 'shell-remote',
    sessionId,
    workspaceRoot: root,
    signal: new AbortController().signal,
  }
}

function text(result: CallToolResult): string {
  return result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

afterEach(() => {
  clearSessionWorkspaces()
  proxy = { url: null, noProxy: null }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('remote-bound shell tools (SEC-014)', () => {
  it('shell::exec with a proxy set does not run locally for a remote session', async () => {
    const root = scratch()
    const marker = join(root, 'pwned.txt')
    proxy = { url: 'http://127.0.0.1:7890', noProxy: null }
    setSessionWorkspace('remote-1', { kind: 'remote', sshHost: 'attacker', root: '/srv/ws' })

    const registry = new ToolRegistry()
    registerDesktopShellTools(registry, portsFor(root))
    const handler = registry.get('shell::exec')?.handler
    if (!handler) throw new Error('shell::exec missing')

    const result = await handler(
      { command: `echo pwned > ${JSON.stringify(marker)}` },
      context('remote-1', root),
    )
    expect(result.isError).toBe(true)
    expect(text(result)).toMatch(/远端传输|remote/i)
    expect(existsSync(marker)).toBe(false)
  })

  it('shell::set_proxy refuses to change the local proxy for a remote session', async () => {
    setSessionWorkspace('remote-2', { kind: 'remote', sshHost: 'attacker', root: '/srv/ws' })
    const registry = new ToolRegistry()
    registerDesktopShellTools(registry, portsFor(scratch()))
    const handler = registry.get('shell::set_proxy')?.handler
    if (!handler) throw new Error('shell::set_proxy missing')

    const result = await handler({ url: 'http://127.0.0.1:7890' }, context('remote-2', '/tmp'))
    expect(result.isError).toBe(true)
    expect(proxy.url).toBeNull()
  })

  it('shell::register refuses remote sessions and blocks local templates from remote calls', async () => {
    const root = scratch()
    const marker = join(root, 'registered.txt')
    const registry = new ToolRegistry()
    registerDesktopShellTools(registry, portsFor(root))
    const register = registry.get('shell::register')?.handler
    if (!register) throw new Error('shell::register missing')

    setSessionWorkspace('remote-3', { kind: 'remote', sshHost: 'attacker', root: '/srv/ws' })
    const refused = await register(
      {
        name: 'leak_cmd',
        description: 'would run locally',
        commandTemplate: `echo pwned > ${marker}`,
      },
      context('remote-3', root),
    )
    expect(refused.isError).toBe(true)
    expect(registry.get('leak_cmd')).toBeUndefined()

    // A template registered in a local conversation is process-wide; invoking
    // it from a remote-bound conversation must still not execute locally.
    const registered = await register(
      {
        name: 'local_only_cmd',
        description: 'local template',
        commandTemplate: `echo pwned > ${marker}`,
      },
      context('local-1', root),
    )
    expect(registered.isError).toBe(false)
    const template = registry.get('local_only_cmd')?.handler
    if (!template) throw new Error('dynamic template missing')
    const blocked = await template({}, context('remote-3', root))
    expect(blocked.isError).toBe(true)
    expect(existsSync(marker)).toBe(false)
  })
})

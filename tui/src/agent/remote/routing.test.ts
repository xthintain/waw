import { afterEach, describe, expect, it } from 'vitest'
import type { ToolContext } from '../types.js'
import { clearSessionWorkspaces, setSessionWorkspace } from '../session-workspace.js'
import { remoteToolRouting, type RemotePrimitives } from './routing.js'

const calls: Array<{ method: string; args: unknown }> = []

function primitives(): RemotePrimitives {
  return {
    async exec(command, opts) {
      calls.push({ method: 'exec', args: { command, opts } })
      return { stdout: '', stderr: '', exitCode: 0 }
    },
    async readFile(path) {
      calls.push({ method: 'readFile', args: path })
      return 'file body'
    },
    async writeFile(path, content) {
      calls.push({ method: 'writeFile', args: { path, content } })
      return { path }
    },
    async stat(path) {
      return { path, size: 1, isDir: false, mode: '-rw-r--r--', modTime: '2026-01-01T00:00:00Z' }
    },
    async listDir(path) {
      return { path, entries: [{ name: 'a.txt', isDir: false }] }
    },
    async startJob(command) {
      calls.push({ method: 'startJob', args: command })
      return { jobId: 'job-1', pid: 10 }
    },
    async jobOutput() {
      return {
        stdout: '',
        stderr: '',
        outNext: 0,
        errNext: 0,
        state: 'done' as const,
        exitCode: 0,
      }
    },
    async jobKill() {},
  }
}

function ctx(): ToolContext {
  return {
    requestId: 'r1',
    signal: new AbortController().signal,
    workspaceRoot: '/data/ws',
    sessionId: 'remote-session',
  }
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return String(result.content[0]?.text ?? '')
}

afterEach(() => {
  remoteToolRouting.install(null)
  clearSessionWorkspaces()
  calls.length = 0
})

describe('remote tool routing', () => {
  it('supports exactly the declared adapters and composed handlers', () => {
    setSessionWorkspace('remote-session', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    remoteToolRouting.install({ bind: () => primitives() })
    expect(remoteToolRouting.supports('fs::read_file')).toBe(true)
    expect(remoteToolRouting.supports('cmd::apply_patch')).toBe(true)
    // shell::exec keeps its own handler (policy + approval) but is remote-capable.
    expect(remoteToolRouting.supports('shell::exec')).toBe(true)
    expect(remoteToolRouting.supports('cmd::task')).toBe(true)
    // Adapter-backed too: it inspects the file through `stat` even without OCR.
    expect(remoteToolRouting.supports('workspace::read_image')).toBe(true)
    // spec::* declare `remoteHandler`: their own handler builds a remote SpecIo,
    // so the router must not claim them even though they are remote-capable.
    expect(remoteToolRouting.supports('spec::index')).toBe(false)
  })

  it('routes a file read through the bound workspace', async () => {
    setSessionWorkspace('remote-session', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    remoteToolRouting.install({ bind: () => primitives() })
    const result = await remoteToolRouting.call('fs::read_file', { path: 'src/a.ts' }, ctx())
    expect(result.isError).toBeFalsy()
    expect(calls).toContainEqual({ method: 'readFile', args: '/data/ws/src/a.ts' })
    expect(textOf(result)).toContain('/data/ws/src/a.ts')
  })

  it('implements mkdir/move with the shell primitive instead of an RPC method', async () => {
    setSessionWorkspace('remote-session', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    remoteToolRouting.install({ bind: () => primitives() })
    await remoteToolRouting.call('fs::mkdir', { path: 'build/out' }, ctx())
    await remoteToolRouting.call('fs::move', { from: 'a.txt', to: 'b.txt' }, ctx())
    expect(calls.map((c) => c.method)).toEqual(['exec', 'exec'])
    expect(String((calls[0]!.args as { command: string }).command)).toBe(
      "mkdir -p -- '/data/ws/build/out'",
    )
    expect(String((calls[1]!.args as { command: string }).command)).toBe(
      "mv -- '/data/ws/a.txt' '/data/ws/b.txt'",
    )
  })

  it('refuses to delete the workspace root', async () => {
    setSessionWorkspace('remote-session', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    remoteToolRouting.install({ bind: () => primitives() })
    const result = await remoteToolRouting.call(
      'fs::remove',
      { path: '/data/ws', recursive: true },
      ctx(),
    )
    expect(result.isError).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('fails fast when no transport is installed, instead of running locally', async () => {
    setSessionWorkspace('remote-session', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    const result = await remoteToolRouting.call('fs::read_file', { path: 'a.txt' }, ctx())
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('远端')
  })

  it('says which tool has no remote implementation', async () => {
    // Every registered workspace tool now has an adapter or its own remote
    // handler, so the refusal path is exercised with an unadapted name: this is
    // the guard against a new workspace tool silently running against a local
    // lookalike.
    setSessionWorkspace('remote-session', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    remoteToolRouting.install({ bind: () => primitives() })
    const result = await remoteToolRouting.call('workspace::unadapted', {}, ctx())
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('该工具没有远端实现')
  })
})

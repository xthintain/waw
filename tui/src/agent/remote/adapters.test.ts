import { afterEach, describe, expect, it } from 'vitest'
import type { ToolContext } from '../types.js'
import { clearSessionWorkspaces, setSessionWorkspace } from '../session-workspace.js'
import { remoteToolRouting, type RemotePrimitives } from './routing.js'

const PATCH = [
  '--- a/sub/e2e.txt',
  '+++ b/sub/e2e.txt',
  '@@ -1 +1 @@',
  '-hello-remote',
  '+patched-remote',
  '',
].join('\n')

type ExecResult = { stdout: string; stderr: string; exitCode: number }

function provider(results: ExecResult[]): { primitives: RemotePrimitives; calls: string[] } {
  const queue = [...results]
  const calls: string[] = []
  const next = (): ExecResult => queue.shift() ?? { stdout: '', stderr: '', exitCode: 0 }
  const primitives: RemotePrimitives = {
    async exec(command) {
      calls.push(command)
      return next()
    },
    async readFile() {
      return ''
    },
    async writeFile(path) {
      return { path }
    },
    async stat(path) {
      return { path, size: 0, isDir: false, mode: '-rw-r--r--', modTime: '2026-01-01T00:00:00Z' }
    },
    async listDir(path) {
      return { path, entries: [] }
    },
    async startJob() {
      return { jobId: 'job-1', pid: 1 }
    },
    async jobOutput() {
      return { stdout: '', stderr: '', outNext: 0, errNext: 0, state: 'done' as const, exitCode: 0 }
    },
    async jobKill() {},
  }
  return { primitives, calls }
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
})

describe('remote cmd::apply_patch', () => {
  it('reports why a patch did not apply instead of retrying at -p0', async () => {
    // The file was written without a trailing newline, so the context line did
    // not match. A -p0 retry would answer "b/sub/e2e.txt: No such file", which
    // hides the real reason and sends the model looking for a path bug.
    const { primitives, calls } = provider([
      {
        stdout: '',
        stderr: 'error: patch failed: sub/e2e.txt:1\nerror: sub/e2e.txt: patch does not apply',
        exitCode: 1,
      },
    ])
    setSessionWorkspace('remote-session', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    remoteToolRouting.install({ bind: () => primitives })

    const result = await remoteToolRouting.call('cmd::apply_patch', { patch: PATCH }, ctx())
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('patch does not apply')
    // One apply attempt, then the temp patch is removed.
    expect(calls.filter((c) => c.includes('git -C'))).toHaveLength(1)
  })

  it('retries at -p0 only when the patch names files without a prefix', async () => {
    const { primitives, calls } = provider([
      { stdout: '', stderr: 'error: b/sub/e2e.txt: No such file or directory', exitCode: 1 },
      { stdout: '', stderr: '', exitCode: 0 },
    ])
    setSessionWorkspace('remote-session', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    remoteToolRouting.install({ bind: () => primitives })

    const result = await remoteToolRouting.call('cmd::apply_patch', { patch: PATCH }, ctx())
    expect(result.isError).toBeFalsy()
    const applies = calls.filter((c) => c.includes('git -C'))
    expect(applies).toHaveLength(2)
    expect(applies[1]).toContain('-p0')
  })

  it('keeps workspace::read_image available on a remote host', async () => {
    const { primitives } = provider([])
    primitives.stat = async (path) => ({
      path,
      size: 2048,
      isDir: false,
      mode: '-rw-r--r--',
      modTime: '2026-01-01T00:00:00Z',
    })
    setSessionWorkspace('remote-session', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    remoteToolRouting.install({ bind: () => primitives })

    const result = await remoteToolRouting.call('workspace::read_image', { path: 'a.png' }, ctx())
    // Desktop has no OCR model locally either: both sides inspect the file and
    // say so. The point is the tool is not silently missing from the surface.
    expect(result.isError).toBe(true)
    const text = textOf(result)
    expect(text).toContain('no vision OCR service')
    expect(text).toContain('"bytes": 2048')
    expect(text).toContain('image/png')
  })
})

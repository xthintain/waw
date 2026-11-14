import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { encodeFrame, RemoteRpcClient } from '../src/business/remote/remote-rpc.client'
import { RemoteTargetsStore } from '../src/business/remote/remote-targets.store'
import { createShellExecHandler } from '../src/business/tools/host/shell-exec.tool'
import type { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import type { SshRemoteService } from '../src/business/remote/ssh-remote.service'
import { Readable, Writable } from 'node:stream'

describe('remote-rpc frame', () => {
  it('encodeFrame 带长度前缀', () => {
    const buf = encodeFrame({ id: '1', ok: true })
    expect(buf.readUInt32BE(0)).toBe(buf.length - 4)
    expect(JSON.parse(buf.subarray(4).toString())).toEqual({ id: '1', ok: true })
  })

  it('RemoteRpcClient 匹配响应', async () => {
    const chunks: Buffer[] = []
    const stdin = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.from(chunk))
        cb()
      },
    })
    const stdout = new Readable({ read() {} })
    const client = new RemoteRpcClient(stdin, stdout, 'tok')
    const p = client.call('ping', {})
    // 解析请求 id
    const req = JSON.parse(chunks[0]!.subarray(4).toString()) as { id: string }
    stdout.push(encodeFrame({ id: req.id, ok: true, result: { pong: 'ok' } }))
    const resp = await p
    expect(resp.ok).toBe(true)
    client.close()
  })
})

describe('RemoteTargetsStore', () => {
  const dir = join(process.cwd(), 'data-test-remote-targets')
  const path = join(dir, 'targets.json')

  beforeEach(() => {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    process.env.REMOTE_TARGETS_PATH = path
  })

  afterEach(() => {
    delete process.env.REMOTE_TARGETS_PATH
    rmSync(dir, { recursive: true, force: true })
  })

  it('CRUD local target', () => {
    const store = new RemoteTargetsStore()
    const t = store.create({
      name: 'local',
      remoteWorkspaceRoot: '/tmp/ws',
      auth: { kind: 'local' },
    })
    expect(t.host).toBe('local')
    expect(store.list()).toHaveLength(1)
    expect(store.remove(t.id)).toBe(true)
    expect(store.list()).toHaveLength(0)
  })
})

describe('shell_exec remote 分流', () => {
  it('有 remoteTargetId 时走 remote.exec', async () => {
    const settings = {
      evaluateShellCommand: vi.fn(async () => ({ ok: true as const, cwd: '/tmp/ws' })),
    } as unknown as WorkspaceSettingsService
    const remote = {
      exec: vi.fn(async () => ({ stdout: 'hi\n', stderr: '', exitCode: 0 })),
    } as unknown as SshRemoteService
    const handler = createShellExecHandler(settings, remote)
    const result = await handler(
      { command: 'echo hi' },
      {
        requestId: 'r1',
        signal: new AbortController().signal,
        remoteTargetId: 'rt-1',
        remoteWorkspaceRoot: '/tmp/ws',
      },
    )
    expect(remote.exec).toHaveBeenCalled()
    expect(result.isError).toBeFalsy()
    expect(result.content[0]?.text).toContain('remoteTargetId')
  })
})

describe('workspace fs tools remote 分流', () => {
  it('read/write/stat/list/mkdir/remove/move 走 remote', async () => {
    const { registerWorkspaceFsTools } =
      await import('../src/business/tools/host/workspace-fs.tools')
    const { ToolRegistry } = await import('../src/business/tools/surface/tool-registry')
    const registry = new ToolRegistry()
    const settings = {
      peekWorkspaceRoot: () => '/tmp/ws',
    } as unknown as WorkspaceSettingsService
    const remote = {
      readFile: vi.fn(async () => 'hello'),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({
        path: '/workspace/a.txt',
        size: 5,
        isDir: false,
        mode: '-rw-r--r--',
        modTime: '2026-01-01T00:00:00Z',
      })),
      listDir: vi.fn(async () => ({
        path: '/workspace',
        entries: [{ name: 'a.txt', isDir: false, size: 5 }],
      })),
      mkdir: vi.fn(async () => ({ path: '/workspace/d' })),
      remove: vi.fn(async () => ({ path: '/workspace/a.txt' })),
      move: vi.fn(async () => ({ from: '/workspace/a.txt', to: '/workspace/b.txt' })),
    } as unknown as SshRemoteService
    registerWorkspaceFsTools(registry, settings, remote)
    const ctx = {
      requestId: 'r',
      signal: AbortSignal.abort(),
      remoteTargetId: 'rt-1',
      remoteWorkspaceRoot: '/workspace',
    }
    await registry.get('fs::write_file')!.handler({ path: 'a.txt', content: 'hello' }, ctx)
    expect(remote.writeFile).toHaveBeenCalled()
    const read = await registry.get('fs::read_file')!.handler({ path: 'a.txt' }, ctx)
    expect(remote.readFile).toHaveBeenCalled()
    expect(read.content[0]?.text).toContain('hello')
    const st = await registry.get('fs::stat_path')!.handler({ path: 'a.txt' }, ctx)
    expect(remote.stat).toHaveBeenCalled()
    expect(st.content[0]?.text).toContain('isDir')
    await registry.get('fs::list_dir')!.handler({ path: '.' }, ctx)
    expect(remote.listDir).toHaveBeenCalled()
    await registry.get('fs::mkdir')!.handler({ path: 'd' }, ctx)
    expect(remote.mkdir).toHaveBeenCalled()
    await registry.get('fs::remove')!.handler({ path: 'a.txt' }, ctx)
    expect(remote.remove).toHaveBeenCalled()
    await registry.get('fs::move')!.handler({ from: 'a.txt', to: 'b.txt' }, ctx)
    expect(remote.move).toHaveBeenCalled()
  })
})

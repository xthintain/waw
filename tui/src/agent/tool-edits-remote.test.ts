/**
 * The edit ledger must not measure a remote workspace with local file reads.
 *
 * A remote conversation's files live on the other host: `countFileLines` on the
 * same path finds nothing here, and the tally used to read every such write as
 * "+0 -0". The transport can now measure those files on the host; with no
 * transport (or an older plugin) the row stays honestly unknown. A patch's own
 * text is measurable on any host.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileEditLedger } from './file-edit-ledger.js'
import { clearSessionWorkspaces, setSessionWorkspace } from './session-workspace.js'
import { ToolExecutor, type RemoteLineCounter } from './tool-executor.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import type { ToolContext } from './types.js'

function registry(): ToolRegistry {
  const tools = new ToolRegistry()
  for (const name of ['shell::exec', 'fs::write_file', 'cmd::apply_patch']) {
    tools.register({ name, description: name, inputSchema: { type: 'object' } }, async () => ({
      content: [{ type: 'text', text: 'ok' }],
    }))
  }
  return tools
}

function executorWith(ledger: FileEditLedger, counter?: RemoteLineCounter): ToolExecutor {
  const tools = registry()
  const executor = new ToolExecutor(tools, new RunToolSurface(tools))
  executor.setEditLedger(ledger)
  if (counter) executor.setRemoteLineCounter(counter)
  return executor
}

/**
 * Answers calls in order: the before-pass first, then the after-pass (the
 * executor issues one call per target per pass).
 */
function counterSeq(steps: Array<number | 'missing' | 'not-file'>): {
  counter: RemoteLineCounter
  calls: () => number
} {
  let call = 0
  const counter: RemoteLineCounter = async () => {
    const next = steps[Math.min(call, steps.length - 1)] ?? 0
    call += 1
    return typeof next === 'number' ? { lines: next } : { reason: next }
  }
  return { counter, calls: () => call }
}

const remoteCtx: ToolContext = {
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: '/home/user',
  sessionId: 'remote-1',
}

const bindRemote = (): void =>
  setSessionWorkspace('remote-1', { kind: 'remote', sshHost: 'lab', root: '/home/user' })

afterEach(() => clearSessionWorkspaces())

describe('edit ledger on a remote workspace', () => {
  it('records a shell redirect as unknown when the transport cannot measure', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    await executorWith(ledger).call('shell::exec', { command: 'echo hi > out.txt' }, remoteCtx)
    expect(ledger.formatMeta()).toBe(['改动文件：', '  out.txt'].join('\n'))
    expect(ledger.entries()[0]?.unknown).toBe(true)
  })

  it('records a remote write_file as unknown when the transport cannot measure', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    await executorWith(ledger).call(
      'fs::write_file',
      { path: 'notes.md', content: 'a\nb\nc\n' },
      remoteCtx,
    )
    expect(ledger.entries()[0]).toMatchObject({ path: 'notes.md', unknown: true })
  })

  it('measures a shell redirect on the host: before 0, after 4', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    const { counter, calls } = counterSeq([0, 4])
    await executorWith(ledger, counter).call(
      'shell::exec',
      { command: 'docker exec box cat x > out.txt' },
      remoteCtx,
    )
    expect(calls()).toBe(2)
    expect(ledger.formatMeta()).toBe(['改动文件：', '  out.txt  +4 -0'].join('\n'))
    expect(ledger.entries()[0]?.unknown).toBeUndefined()
  })

  it('reports a shrinking rewrite as removed lines', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    const { counter } = counterSeq([10, 7])
    await executorWith(ledger, counter).call(
      'shell::exec',
      { command: 'echo x > a.txt' },
      remoteCtx,
    )
    expect(ledger.entries()[0]).toMatchObject({ path: 'a.txt', added: 0, removed: 3 })
  })

  it('treats a missing before-file as zero lines', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    const { counter } = counterSeq(['missing', 3])
    await executorWith(ledger, counter).call(
      'shell::exec',
      { command: 'echo x > new.txt' },
      remoteCtx,
    )
    expect(ledger.entries()[0]).toMatchObject({ added: 3, removed: 0 })
  })

  it('answers the after-pass from the content argument for write_file', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    const { counter, calls } = counterSeq([2])
    await executorWith(ledger, counter).call(
      'fs::write_file',
      { path: 'notes.md', content: 'a\nb\nc\n' },
      remoteCtx,
    )
    expect(calls()).toBe(1)
    expect(ledger.entries()[0]).toMatchObject({ path: 'notes.md', added: 2, removed: 0 })
  })

  it('records unknown when the target was never written', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    const { counter } = counterSeq([0, 'missing'])
    await executorWith(ledger, counter).call(
      'shell::exec',
      { command: 'echo hi > out.txt' },
      remoteCtx,
    )
    expect(ledger.entries()[0]?.unknown).toBe(true)
  })

  it('skips a target that is a directory, like the local stat pass', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    const { counter } = counterSeq([0, 'not-file'])
    await executorWith(ledger, counter).call(
      'shell::exec',
      { command: 'echo hi > out.txt' },
      remoteCtx,
    )
    expect(ledger.isEmpty()).toBe(true)
  })

  it('records unknown when the measurement itself fails', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    const counter: RemoteLineCounter = vi.fn(async () => {
      throw new Error('ssh pipe closed')
    })
    await executorWith(ledger, counter).call(
      'shell::exec',
      { command: 'echo hi > out.txt' },
      remoteCtx,
    )
    expect(ledger.entries()[0]?.unknown).toBe(true)
  })

  it('still counts a patch, whose text is measurable on any host', async () => {
    bindRemote()
    const ledger = new FileEditLedger()
    const { counter, calls } = counterSeq([0])
    const patch = [
      '*** Begin Patch',
      '*** Update File: src/a.ts',
      '@@',
      '-old',
      '+new',
      '+extra',
      '*** End Patch',
    ].join('\n')
    await executorWith(ledger, counter).call('cmd::apply_patch', { patch }, remoteCtx)
    expect(calls()).toBe(0)
    expect(ledger.entries()[0]).toMatchObject({ path: 'src/a.ts', added: 2, removed: 1 })
    expect(ledger.entries()[0]?.unknown).toBeUndefined()
  })
})

/**
 * The edit ledger must not measure a remote workspace with local file reads.
 *
 * A remote conversation's files live on the other host: `countFileLines` on the
 * same path finds nothing here, and the tally used to read every such write as
 * "+0 -0" — three files changed, nothing counted. The row is honest only as
 * "unknown"; a patch's own text is still measurable.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { FileEditLedger } from './file-edit-ledger.js'
import { clearSessionWorkspaces, setSessionWorkspace } from './session-workspace.js'
import { ToolExecutor } from './tool-executor.js'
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

function executorWith(ledger: FileEditLedger): ToolExecutor {
  const tools = registry()
  const executor = new ToolExecutor(tools, new RunToolSurface(tools))
  executor.setEditLedger(ledger)
  return executor
}

const remoteCtx: ToolContext = {
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: '/home/user',
  sessionId: 'remote-1',
}

afterEach(() => clearSessionWorkspaces())

describe('edit ledger on a remote workspace', () => {
  it('records a shell redirect as unknown, not as +0 -0', async () => {
    setSessionWorkspace('remote-1', { kind: 'remote', sshHost: 'lab', root: '/home/user' })
    const ledger = new FileEditLedger()
    await executorWith(ledger).call('shell::exec', { command: 'echo hi > out.txt' }, remoteCtx)
    expect(ledger.formatMeta()).toBe(['改动文件：', '  out.txt'].join('\n'))
    expect(ledger.entries()[0]?.unknown).toBe(true)
  })

  it('records a remote write_file as unknown too', async () => {
    setSessionWorkspace('remote-1', { kind: 'remote', sshHost: 'lab', root: '/home/user' })
    const ledger = new FileEditLedger()
    await executorWith(ledger).call(
      'fs::write_file',
      { path: 'notes.md', content: 'a\nb\nc\n' },
      remoteCtx,
    )
    expect(ledger.entries()[0]).toMatchObject({ path: 'notes.md', unknown: true })
  })

  it('still counts a patch, whose text is measurable on any host', async () => {
    setSessionWorkspace('remote-1', { kind: 'remote', sshHost: 'lab', root: '/home/user' })
    const ledger = new FileEditLedger()
    const patch = [
      '*** Begin Patch',
      '*** Update File: src/a.ts',
      '@@',
      '-old',
      '+new',
      '+extra',
      '*** End Patch',
    ].join('\n')
    await executorWith(ledger).call('cmd::apply_patch', { patch }, remoteCtx)
    expect(ledger.entries()[0]).toMatchObject({ path: 'src/a.ts', added: 2, removed: 1 })
    expect(ledger.entries()[0]?.unknown).toBeUndefined()
  })
})

/**
 * Shell writes are measured where the command actually wrote them.
 *
 * Models write files after changing directory:
 *   mkdir -p logo-preview/animals && cd logo-preview/animals && cat > a.svg <<EOF
 * The ledger used to resolve `a.svg` against the workspace root, read a path
 * that never existed, and print "+0 -0" for every such file — a tally that
 * looked honest and was not.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FileEditLedger } from './file-edit-ledger.js'
import { ToolExecutor } from './tool-executor.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import type { ToolContext } from './types.js'

let root = ''

function executorWith(ledger: FileEditLedger, run: () => void): ToolExecutor {
  const tools = new ToolRegistry()
  tools.register(
    { name: 'shell::exec', description: 'shell', inputSchema: { type: 'object' } },
    async () => {
      run()
      return { content: [{ type: 'text' as const, text: 'ok' }] }
    },
  )
  const executor = new ToolExecutor(tools, new RunToolSurface(tools))
  executor.setEditLedger(ledger)
  return executor
}

function ctx(): ToolContext {
  return {
    requestId: 'r1',
    signal: new AbortController().signal,
    workspaceRoot: root,
    sessionId: 'local-1',
  }
}

function write(rel: string, text: string): void {
  const abs = join(root, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, text)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'waw-shell-edits-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('edit ledger for shell writes', () => {
  it('counts a heredoc written after `cd`, at the directory it wrote into', async () => {
    const ledger = new FileEditLedger()
    const command = [
      'mkdir -p logo-preview/animals && cd logo-preview/animals',
      "cat > a.svg <<'EOF'",
      '<svg><g/></svg>',
      'EOF',
    ].join('\n')

    await executorWith(ledger, () =>
      write('logo-preview/animals/a.svg', '<svg>\n<g/>\n</svg>'),
    ).call('shell::exec', { command }, ctx())

    expect(ledger.entries()[0]).toMatchObject({
      path: 'logo-preview/animals/a.svg',
      added: 3,
      removed: 0,
    })
    expect(ledger.formatMeta()).toBe('改动文件：\n  logo-preview/animals/a.svg  +3 -0')
  })

  it('records every file a multi-heredoc command writes', async () => {
    const ledger = new FileEditLedger()
    const command = [
      'cd sub && cat > a.txt <<EOF',
      'one',
      'EOF',
      'cat > b.txt <<EOF',
      'two',
      'three',
      'EOF',
    ].join('\n')

    await executorWith(ledger, () => {
      write('sub/a.txt', 'one')
      write('sub/b.txt', 'two\nthree')
    }).call('shell::exec', { command }, ctx())

    expect(ledger.formatMeta()).toBe(
      ['改动文件：', '  sub/a.txt  +1 -0', '  sub/b.txt  +2 -0'].join('\n'),
    )
  })

  it('records nothing for a read-only command that discards its output', async () => {
    const ledger = new FileEditLedger()
    await executorWith(ledger, () => undefined).call(
      'shell::exec',
      { command: 'lscpu > /dev/null 2>&1' },
      ctx(),
    )

    expect(ledger.isEmpty()).toBe(true)
    expect(ledger.formatMeta()).toBeNull()
  })

  it('skips redirect targets that are not regular files', async () => {
    const ledger = new FileEditLedger()
    // `out` exists, but it is a directory — a redirect into it is a shell error,
    // not a file edit to report.
    await executorWith(ledger, () => mkdirSync(join(root, 'out'), { recursive: true })).call(
      'shell::exec',
      { command: 'mkdir -p out && echo x > out' },
      ctx(),
    )

    expect(ledger.isEmpty()).toBe(true)
  })

  it('says the delta is unknown when the redirect cannot be located', async () => {
    const ledger = new FileEditLedger()
    const command = 'cd "$OUT_DIR" && cat > report.txt <<EOF\nhi\nEOF'

    // The handler wrote nothing here (the shell expanded a variable we cannot
    // resolve), so there is no file to measure — not a zero-line file.
    await executorWith(ledger, () => undefined).call('shell::exec', { command }, ctx())

    expect(ledger.entries()[0]).toMatchObject({ path: 'report.txt', unknown: true })
    expect(ledger.formatMeta()).toBe('改动文件：\n  report.txt')
  })
})

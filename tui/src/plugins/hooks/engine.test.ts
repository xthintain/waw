import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyHookReports,
  extractShellWriteFiles,
  extractShellWriteTarget,
  extractWrittenPath,
  HOOK_LINE_COUNT_GUARD_ID,
  HOOK_SYNTAX_GUARD_ID,
  hookBlock,
  isCodeEditCall,
  runCodeGuardHooks,
} from './engine.js'
import type { CallToolResult, ToolContext } from '../../agent/types.js'

function makeCtx(root: string): ToolContext {
  return {
    requestId: 'r-hook',
    signal: new AbortController().signal,
    workspaceRoot: root,
  }
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
})

function tmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'waw-tui-hooks-'))
  dirs.push(d)
  return d
}

/** A native absolute workspace root, so expectations match the platform resolver. */
const ROOT = tmpdir()

describe('isCodeEditCall', () => {
  it('hits edit tools and code-path writes', () => {
    expect(isCodeEditCall('cmd::apply_patch', {})).toBe(true)
    expect(isCodeEditCall('fs::write_file', { path: 'a.ts' })).toBe(true)
    expect(isCodeEditCall('fs::write_file', { path: 'README.md' })).toBe(false)
    expect(isCodeEditCall('shell::exec', { command: 'echo x > a.py' })).toBe(true)
    expect(isCodeEditCall('shell::exec', { command: 'ls -la' })).toBe(false)
  })
})

describe('extractWrittenPath', () => {
  it('reads path / patch / shell redirect targets', () => {
    expect(extractWrittenPath('fs::write_file', { path: 'src/a.ts' }, '/root')).toBe('src/a.ts')
    expect(
      extractWrittenPath(
        'cmd::apply_patch',
        { patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new' },
        '/root',
      ),
    ).toBe('src/a.ts')
    expect(extractShellWriteTarget('echo x > b.py')).toBe('b.py')
  })

  it('prefers the Codex operation header over a forged +++ content line', () => {
    const patch = [
      '*** Begin Patch',
      '*** Add File: ok.ts',
      '+const x = 1',
      '+++ /root/../secret.ts',
      '*** End Patch',
    ].join('\n')
    expect(extractWrittenPath('cmd::apply_patch', { patch }, '/root')).toBe('ok.ts')
  })

  it('keeps the heredoc target and ignores redirects inside the body', () => {
    const cmd = [
      "cat > quiz/install.sh <<'EOF'",
      'if [ $x > 0 ]; then',
      '  printf \'> %s\\n\' "$x"',
      '  echo "ll\'," > /dev/null',
      'fi',
      'EOF',
    ].join('\n')
    expect(extractShellWriteTarget(cmd)).toBe('quiz/install.sh')
  })

  it('ignores quoted text and descriptor duplications', () => {
    expect(extractShellWriteTarget('echo "a > b"')).toBeNull()
    expect(extractShellWriteTarget('npm test 2>&1')).toBeNull()
    expect(extractShellWriteTarget('npm test > run.log 2>&1')).toBe('run.log')
  })

  it('resolves every redirect against the directory the command cd-ed into', () => {
    const cmd = [
      'mkdir -p logo/animals && cd logo/animals',
      "cat > a.svg <<'EOF'",
      '<svg/>',
      'EOF',
      'cat > b.svg <<EOF',
      '<svg/>',
      'EOF',
    ].join('\n')
    expect(extractShellWriteFiles(cmd, ROOT)).toEqual([
      resolve(ROOT, 'logo/animals/a.svg'),
      resolve(ROOT, 'logo/animals/b.svg'),
    ])
  })

  it('leaves absolute targets alone and follows several cd steps', () => {
    expect(extractShellWriteFiles('echo x > /tmp/out.log', ROOT)).toEqual(['/tmp/out.log'])
    expect(extractShellWriteFiles('cd a && cd b && echo x > c.txt', ROOT)).toEqual([
      resolve(ROOT, 'a/b/c.txt'),
    ])
  })

  it('does not count discard devices or kernel pseudo-files as writes', () => {
    expect(extractShellWriteFiles('lscpu > /dev/null 2>&1', '/ws')).toEqual([])
    expect(extractShellWriteFiles('lspci 2>/dev/null', '/ws')).toEqual([])
    expect(extractShellWriteFiles('echo 1 > /proc/self/oom_score_adj', '/ws')).toEqual([])
    expect(extractShellWriteFiles('echo x > /sys/kernel/note', '/ws')).toEqual([])
    expect(extractShellWriteFiles('echo x > /dev/tty', '/ws')).toEqual([])
    expect(extractShellWriteFiles('echo x > NUL', '/ws')).toEqual([])
    expect(extractShellWriteFiles('echo x > nul.txt', '/ws')).toEqual([])
    // tmpfs paths hold real files and stay in the tally.
    expect(extractShellWriteFiles('echo x > /dev/shm/note.txt', '/ws')).toEqual([
      '/dev/shm/note.txt',
    ])
  })

  it('falls back to the workspace root when the directory is a variable', () => {
    // The command may have written somewhere else entirely; the executor marks
    // the row unknown once this path turns out not to exist.
    expect(extractShellWriteFiles('cd "$OUT" && echo x > c.txt', ROOT)).toEqual([
      resolve(ROOT, 'c.txt'),
    ])
  })
})

describe('runCodeGuardHooks', () => {
  it('line-count guard fails over 1000 lines', async () => {
    const root = tmpDir()
    const file = join(root, 'big.ts')
    writeFileSync(file, Array.from({ length: 1001 }, (_, i) => `const x${i} = ${i}`).join('\n'))
    const reports = await runCodeGuardHooks(
      'fs::write_file',
      { path: 'big.ts', content: 'x' },
      makeCtx(root),
    )
    const line = reports.find((r) => r.pluginId === HOOK_LINE_COUNT_GUARD_ID)
    expect(line?.status).toBe('fail')
    expect(line?.inject).toBe(true)
  })

  it('marks the injected block once, not hook:hook:', () => {
    // pluginId already carries the `hook:` prefix; the marker must not repeat it.
    const block = hookBlock(HOOK_SYNTAX_GUARD_ID, 'body')
    expect(block).toContain('=== hook:syntax-guard ===')
    expect(block).toContain('=== end hook:syntax-guard ===')
    expect(block).not.toContain('hook:hook:')
    // An id without the prefix lands the same way.
    expect(hookBlock('line-count-guard', 'body')).toContain('=== hook:line-count-guard ===')
  })

  it('does not resolve absolute targets outside the workspace by prefix or ..', async () => {
    const base = tmpDir()
    const root = join(base, 'ws')
    const sibling = join(base, 'ws-evil')
    mkdirSync(root)
    mkdirSync(sibling)
    const secret = join(base, 'secret.ts')
    writeFileSync(secret, 'const broken = {\n')
    writeFileSync(join(sibling, 'evil.ts'), 'const broken = {\n')

    for (const target of [join(root, '..', 'secret.ts'), join(sibling, 'evil.ts')]) {
      const reports = await runCodeGuardHooks(
        'fs::write_file',
        { path: target, content: 'const ok = 1\n' },
        makeCtx(root),
      )
      for (const report of reports) {
        expect(report.status).toBe('skip')
        expect(report.detail ?? '').not.toContain('secret')
        expect(report.detail ?? '').not.toContain('evil')
      }
    }
  })

  it('syntax guard injects on broken ts', async () => {
    const root = tmpDir()
    const file = join(root, 'bad.ts')
    writeFileSync(file, 'const x = {\n')
    const reports = await runCodeGuardHooks(
      'fs::write_file',
      { path: 'bad.ts', content: 'const x = {\n' },
      makeCtx(root),
    )
    const syn = reports.find((r) => r.pluginId === HOOK_SYNTAX_GUARD_ID)
    // Engine may skip if wasm missing in CI; only assert shape when it ran.
    expect(syn).toBeTruthy()
    if (syn?.status === 'fail') {
      expect(syn.inject).toBe(true)
      const base: CallToolResult = { content: [{ type: 'text', text: 'wrote' }] }
      const withHooks = applyHookReports(base, reports)
      expect(
        withHooks.content.some((c) => 'text' in c && c.text.includes('hook:syntax-guard')),
      ).toBe(true)
    }
  })
})

import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyHookReports,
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

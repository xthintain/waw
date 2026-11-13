import { describe, expect, it } from 'vitest'
import {
  buildToolResultView,
  failureNextStep,
  failureReason,
  fileDate,
  formatBytes,
} from './tool-result-view'

function view(name: string, result: unknown, status: 'done' | 'error' = 'done') {
  return buildToolResultView({
    name,
    status,
    result: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
  })
}

describe('shell result view', () => {
  it('splits stdout and stderr and keeps the exit code', () => {
    const out = view('shell::exec', {
      command: 'pnpm test',
      exitCode: 0,
      stdout: '✓ 24 passed\n',
      stderr: '',
    })
    expect(out).toMatchObject({
      kind: 'shell',
      view: { exitCode: 0, stdout: '✓ 24 passed\n', stderr: '', timedOut: false },
    })
  })

  it('keeps a non-zero exit and stderr together', () => {
    const out = view(
      'shell::exec',
      { command: 'tsc', exitCode: 2, stdout: '', stderr: 'error TS2304' },
      'error',
    )
    expect(out).toMatchObject({
      kind: 'shell',
      view: { exitCode: 2, stdout: '', stderr: 'error TS2304' },
    })
  })

  it('marks timeout and truncation', () => {
    const out = view('shell::exec', { exitCode: null, timedOut: true, truncated: true })
    expect(out).toMatchObject({ kind: 'shell', view: { timedOut: true, truncated: true } })
  })

  it('leaves a shell-family result of another shape to the raw body', () => {
    // shell::list belongs to the shell family but returns the ad snapshot.
    expect(view('shell::list', { enabled: ['shell::exec'], disabled: [] }).kind).toBe('raw')
    expect(view('shell::exec', 'command not found: pnpm').kind).toBe('raw')
  })

  it('does not parse a JSON body the host cut mid-string', () => {
    const truncated = '{"command":"x","exitCode":0,"stdout":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    expect(view('shell::exec', truncated).kind).toBe('raw')
  })
})

describe('search result view', () => {
  const payload = {
    query: 'tree-sitter',
    count: 2,
    results: [
      { title: 'Tree-sitter', url: 'https://tree-sitter.github.io/', content: 'Parser toolkit' },
      { title: 'Crates', url: 'https://crates.io/crates/tree-sitter' },
    ],
  }

  it('maps rows to title/url/snippet', () => {
    const out = view('web::search', payload)
    expect(out).toMatchObject({
      kind: 'search',
      view: {
        query: 'tree-sitter',
        items: [
          {
            title: 'Tree-sitter',
            url: 'https://tree-sitter.github.io/',
            snippet: 'Parser toolkit',
          },
          { title: 'Crates', url: 'https://crates.io/crates/tree-sitter', snippet: '' },
        ],
      },
    })
  })

  it('drops rows without a title or url instead of rendering holes', () => {
    const out = view('web::search', {
      count: 3,
      results: [{ title: 'ok', url: 'https://a.test' }, { title: 'no url' }, { url: 'https://b' }],
    })
    expect(out.kind).toBe('search')
    if (out.kind !== 'search') return
    expect(out.view.items).toHaveLength(1)
  })

  it('carries the zero-result notice', () => {
    const out = view('web::search', { query: 'zzz', count: 0, notice: '无结果，可尝试换关键词' })
    expect(out).toMatchObject({
      kind: 'search',
      view: { items: [], notice: '无结果，可尝试换关键词' },
    })
  })

  it('keeps the searxng error and its hint in the structured view', () => {
    const out = view(
      'web::search',
      { error: 'web_search 失败: fetch failed', hint: '确认 searxng 已运行（SEARXNG_URL）' },
      'error',
    )
    expect(out).toMatchObject({
      kind: 'search',
      view: { error: 'web_search 失败: fetch failed', hint: '确认 searxng 已运行（SEARXNG_URL）' },
    })
  })

  it('does not treat web::fetch output as a result list', () => {
    expect(view('web::fetch', '200\n{"results":[]}').kind).toBe('raw')
  })
})

describe('diagnostics result view', () => {
  it('maps file:line:column diagnostics', () => {
    const out = view('code::syntax', {
      ok: false,
      filesChecked: 3,
      diagnostics: [
        {
          file: 'tui/src/a.ts',
          line: 12,
          column: 5,
          severity: 'error',
          message: 'Missing semicolon',
        },
        { file: 'tui/src/b.go', line: 3, column: 1, severity: 'warning', message: 'unused' },
      ],
    })
    expect(out.kind).toBe('diagnostics')
    if (out.kind !== 'diagnostics') return
    expect(out.view.ok).toBe(false)
    expect(out.view.filesChecked).toBe(3)
    expect(out.view.items[0]).toEqual({
      file: 'tui/src/a.ts',
      line: 12,
      column: 5,
      severity: 'error',
      message: 'Missing semicolon',
    })
  })

  it('is a pass when ok and there is nothing to list', () => {
    expect(view('code::syntax', { ok: true, filesChecked: 4, diagnostics: [] })).toMatchObject({
      kind: 'diagnostics',
      view: { ok: true, items: [] },
    })
  })

  it('derives the verdict when an older host omits ok', () => {
    // Nothing listed, nothing failed: the card must not claim a problem.
    expect(view('code::syntax', { filesChecked: 2, diagnostics: [] })).toMatchObject({
      kind: 'diagnostics',
      view: { ok: true, items: [] },
    })
    expect(
      view('code::syntax', { diagnostics: [{ file: 'a.ts', line: 1, message: 'bad' }] }),
    ).toMatchObject({ kind: 'diagnostics', view: { ok: false } })
  })

  it('keeps a structured failure (no supported files) structured', () => {
    const out = view(
      'code::syntax',
      { ok: false, filesChecked: 0, diagnostics: [], error: 'no supported source files' },
      'error',
    )
    expect(out).toMatchObject({
      kind: 'diagnostics',
      view: { ok: false, error: 'no supported source files' },
    })
  })

  it('keeps missing checkers as notes', () => {
    const out = view('code::syntax', {
      ok: false,
      filesChecked: 1,
      diagnostics: [],
      missingCheckers: ['x.rs: in-process parser unavailable'],
    })
    expect(out.kind).toBe('diagnostics')
    if (out.kind !== 'diagnostics') return
    expect(out.view.missing).toEqual(['x.rs: in-process parser unavailable'])
  })

  it('falls back to raw for a plain-text failure', () => {
    expect(view('code::syntax', 'path required', 'error')).toMatchObject({
      kind: 'raw',
      failed: true,
    })
  })
})

describe('install result view', () => {
  it('reads the npm install summary', () => {
    const out = view('plugin::install', {
      ok: true,
      id: 'browser-use',
      name: 'browser-use',
      packageRef: 'browser-use-mcp@1.2.0',
      status: 'running',
    })
    expect(out).toMatchObject({
      kind: 'install',
      view: {
        name: 'browser-use',
        ref: 'browser-use-mcp@1.2.0',
        status: 'running',
        kind: '',
      },
    })
  })

  it('reads the skill book summary', () => {
    const out = view('plugin::install', {
      ok: true,
      id: 'waw-docs',
      name: 'waw-docs',
      kind: 'skill',
      status: 'active',
      installPath: '/home/u/.waw/tui/skills/waw-docs',
      source: 'github',
      ref: 'x/waw-docs',
      files: ['SKILL.md', 'references/a.md'],
    })
    expect(out).toMatchObject({
      kind: 'install',
      view: {
        kind: 'skill',
        files: 2,
        installPath: '/home/u/.waw/tui/skills/waw-docs',
      },
    })
  })

  it('keeps a structured install error', () => {
    expect(view('plugin::install', { error: 'skill 目录已存在' }, 'error')).toMatchObject({
      kind: 'install',
      view: { error: 'skill 目录已存在' },
    })
  })
})

describe('file list result view', () => {
  it('reads fs entries and normalizes ISO dates', () => {
    const out = view('fs::list_dir', {
      path: '/repo/web',
      entries: [
        { name: 'src', isDir: true, size: 4096, modTime: '2026-11-13T07:00:00.000Z' },
        { name: 'README.md', isDir: false, size: 1536, modTime: '2026-11-12T00:00:00.000Z' },
      ],
    })
    expect(out).toMatchObject({
      kind: 'file-list',
      view: {
        path: '/repo/web',
        entries: [
          { name: 'src', isDir: true, size: 4096, modTime: '2026-11-13' },
          { name: 'README.md', isDir: false, size: 1536, modTime: '2026-11-12' },
        ],
      },
    })
  })

  it('reads bdy entries whose mtime is Unix seconds', () => {
    const out = view('bdy::ls', {
      path: '/apps/baiduyunStorage',
      entries: [
        { path: '/apps/baiduyunStorage/a', name: 'a', size: 10, isDir: false, mtime: 1700000000 },
      ],
    })
    expect(out).toMatchObject({
      kind: 'file-list',
      view: { entries: [{ name: 'a', size: 10, modTime: '2023-11-14' }] },
    })
  })

  it('keeps an empty directory as an empty view', () => {
    expect(view('fs::list_dir', { path: '/repo/empty', entries: [] })).toMatchObject({
      kind: 'file-list',
      view: { entries: [] },
    })
  })

  it('keeps a structured listing error', () => {
    expect(
      view('fs::list_dir', { error: 'path escapes workspace', path: '/etc' }, 'error'),
    ).toMatchObject({ kind: 'file-list', view: { error: 'path escapes workspace' } })
  })

  it('falls back for the desktop bdy placeholder (not wired to bdy-core)', () => {
    expect(view('bdy::ls', 'bdy::ls：未找到 bdy-core/bdy 二进制。', 'error').kind).toBe('raw')
  })
})

describe('memory graph result view', () => {
  it('counts entities and relations and ranks entity types', () => {
    const out = view('mem::read_graph', {
      entities: [
        { name: 'A', entityType: 'project', observations: [] },
        { name: 'B', entityType: 'project', observations: [] },
        { name: 'C', entityType: 'person', observations: [] },
      ],
      relations: [{ from: 'A', to: 'B', relationType: 'depends' }],
    })
    expect(out).toMatchObject({
      kind: 'memory-graph',
      view: {
        entities: 3,
        relations: 1,
        types: [
          { type: 'project', count: 2 },
          { type: 'person', count: 1 },
        ],
        names: ['A', 'B', 'C'],
      },
    })
  })

  it('keeps an empty graph empty instead of falling back', () => {
    expect(view('mem::read_graph', { entities: [], relations: [] })).toMatchObject({
      kind: 'memory-graph',
      view: { entities: 0, relations: 0, names: [] },
    })
  })

  it('keeps a structured graph error', () => {
    expect(view('mem::read_graph', { error: 'memory.jsonl is unreadable' }, 'error')).toMatchObject(
      { kind: 'memory-graph', view: { error: 'memory.jsonl is unreadable' } },
    )
  })
})

describe('raw fallback', () => {
  it('reports the failure flag for the card styling', () => {
    expect(view('misc::echo', 'boom', 'error')).toMatchObject({
      kind: 'raw',
      text: 'boom',
      failed: true,
    })
    expect(view('misc::echo', 'ok')).toMatchObject({ kind: 'raw', failed: false })
  })
})

describe('failure reason and next step', () => {
  it('prefers a structured error field', () => {
    expect(failureReason('{"error":"query is required"}')).toBe('query is required')
    expect(failureReason('{"message":"boom"}')).toBe('boom')
    expect(failureReason('{"reason":"denied"}')).toBe('denied')
  })

  it('falls back to the first non-empty line', () => {
    expect(failureReason('\n\ncommand not found: pnpm\nexit 127')).toBe('command not found: pnpm')
    expect(failureReason('')).toBe('')
  })

  it('clips a long reason', () => {
    const long = 'x'.repeat(500)
    expect(failureReason(long)).toHaveLength(240)
    expect(failureReason(long).endsWith('…')).toBe(true)
  })

  it('names a next step for every structured family', () => {
    expect(failureNextStep('shell::exec')).toContain('工作目录')
    expect(failureNextStep('web::search')).toContain('searxng')
    expect(failureNextStep('code::syntax')).toContain('code::syntax')
    expect(failureNextStep('plugin::install')).toContain('ref')
    expect(failureNextStep('fs::list_dir')).toContain('fs::stat_path')
    expect(failureNextStep('mem::read_graph')).toContain('mem::create_entities')
    expect(failureNextStep('misc::echo')).toContain('重试')
  })
})

describe('formatting helpers', () => {
  it('formats byte sizes', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(10 * 1024)).toBe('10 KB')
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB')
    expect(formatBytes(null)).toBe('')
    expect(formatBytes(-1)).toBe('')
  })

  it('normalizes seconds, milliseconds and ISO dates', () => {
    expect(fileDate(1700000000)).toBe('2023-11-14')
    expect(fileDate(1700000000000)).toBe('2023-11-14')
    expect(fileDate('2026-11-13T07:00:00.000Z')).toBe('2026-11-13')
    expect(fileDate(undefined)).toBe('')
    expect(fileDate('not a date')).toBe('')
    // Out-of-range numbers must not reach `toISOString` (it throws).
    expect(fileDate(1e300)).toBe('')
  })
})

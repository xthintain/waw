import { describe, expect, it } from 'vitest'
import type { TuiInitScan } from '../agent/tui-types'
import { buildInitPrompt, matchScanScope } from './init-instruction'

function scan(): TuiInitScan {
  return {
    root: '/repo',
    scannedAt: '2026-11-05T00:00:00.000Z',
    categories: [
      { name: 'services/agent-service', dirs: 12, files: 120 },
      { name: 'tui', dirs: 8, files: 60 },
    ],
    modules: [
      {
        path: 'services/agent-service/src/index.ts',
        language: 'ts',
        entry: true,
        exports: ['createServer'],
        imports: [],
      },
      {
        path: 'tui/src/host/http-host.ts',
        language: 'ts',
        entry: false,
        exports: ['startHttpHost'],
        imports: [],
      },
    ],
    ioPoints: [
      {
        kind: 'write_file',
        file: 'services/agent-service/src/index.ts',
        line: 10,
        snippet: 'writeFileSync(out, body)',
      },
      {
        kind: 'network',
        file: 'tui/src/host/http-host.ts',
        line: 42,
        snippet: 'fetch(url)',
      },
    ],
    manifests: [{ path: 'package.json', name: 'demo' }],
    truncated: false,
  }
}

describe('matchScanScope', () => {
  it('matches categories and modules case-insensitively', () => {
    const picked = matchScanScope(scan(), 'HTTP-HOST')
    expect(picked.categories).toEqual([])
    expect(picked.modules).toEqual(['tui/src/host/http-host.ts'])
  })

  it('returns nothing for an empty or unknown scope', () => {
    expect(matchScanScope(scan(), '   ')).toEqual({ categories: [], modules: [] })
    expect(matchScanScope(scan(), 'nope')).toEqual({ categories: [], modules: [] })
  })
})

describe('buildInitPrompt', () => {
  it('includes only the selected module and its io points', () => {
    const prompt = buildInitPrompt({
      scope: '宿主 HTTP',
      scan: scan(),
      selectedCategories: [],
      selectedModules: ['tui/src/host/http-host.ts'],
      question: '请求怎么进到 session？',
    })
    expect(prompt).toContain('tui/src/host/http-host.ts')
    expect(prompt).not.toContain('services/agent-service/src/index.ts')
    expect(prompt).toContain('tui/src/host/http-host.ts:42')
    expect(prompt).not.toContain('services/agent-service/src/index.ts:10')
    expect(prompt).toContain('宿主 HTTP')
    expect(prompt).toContain('请求怎么进到 session？')
    expect(prompt).toContain('code::map')
    expect(prompt).toContain('不要修改')
  })

  it('falls back to the whole scan when nothing is selected', () => {
    const prompt = buildInitPrompt({
      scope: '',
      scan: scan(),
      selectedCategories: [],
      selectedModules: [],
    })
    expect(prompt).toContain('services/agent-service/src/index.ts')
    expect(prompt).toContain('tui/src/host/http-host.ts')
    expect(prompt).toContain('未指定')
    expect(prompt).toContain('未验证')
  })

  it('marks truncated scans and clips long lists', () => {
    const wide = scan()
    wide.truncated = true
    wide.modules = Array.from({ length: 80 }, (_, i) => ({
      path: `tui/src/f${i}.ts`,
      language: 'ts',
      entry: false,
      exports: [],
      imports: [],
    }))
    const prompt = buildInitPrompt({
      scope: '',
      scan: wide,
      selectedCategories: [],
      selectedModules: [],
    })
    expect(prompt).toContain('仅抽样')
    expect(prompt).toContain('另有 20 个模块')
  })
})

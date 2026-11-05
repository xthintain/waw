import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { categoryOf, scanProject } from './init-scan.js'

const dirs: string[] = []

function fixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'waw-init-scan-'))
  dirs.push(root)
  return root
}

function write(root: string, rel: string, body: string): void {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, body)
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function sample(): string {
  const root = fixture()
  write(root, 'package.json', JSON.stringify({ name: 'demo', scripts: { test: 'vitest' } }))
  write(
    root,
    'services/alpha/package.json',
    JSON.stringify({ name: '@demo/alpha', scripts: { build: 'tsc' } }),
  )
  write(
    root,
    'services/alpha/src/index.ts',
    [
      "import { helper } from './helper.js'",
      "import fs from 'node:fs'",
      'export interface Opts { verbose?: boolean }',
      'export async function run(opts: Opts): Promise<void> {',
      "  const raw = fs.readFileSync('config.json', 'utf8')",
      "  await fetch('https://example.com')",
      '  helper(raw)',
      '}',
      'export const VERSION = 1',
    ].join('\n'),
  )
  write(root, 'services/alpha/src/helper.ts', 'export function helper(text: string): void {}')
  write(root, 'tui/src/main.ts', 'export async function main(): Promise<void> {}')
  write(root, 'node_modules/pkg/index.ts', 'export const ignored = true')
  write(root, 'desktop/vscode/upstream.ts', 'export const upstream = true')
  write(root, 'notes.txt', 'not source')
  return root
}

describe('scanProject', () => {
  it('groups by directory, excludes build/vendor trees, and records manifests', async () => {
    const root = sample()
    const scan = await scanProject(root)

    const names = scan.categories.map((c) => c.name)
    expect(names).toContain('services/alpha')
    expect(names).toContain('tui')
    expect(names.some((n) => n.startsWith('node_modules'))).toBe(false)
    expect(names.some((n) => n.startsWith('desktop'))).toBe(false)

    expect(scan.manifests.map((m) => m.name).sort()).toEqual(['@demo/alpha', 'demo'])
    expect(scan.manifests.find((m) => m.name === 'demo')?.scripts).toEqual(['test'])
  })

  it('lists source modules with exports, imports and entry flags', async () => {
    const scan = await scanProject(sample())
    const index = scan.modules.find((m) => m.path === 'services/alpha/src/index.ts')
    expect(index).toBeDefined()
    expect(index?.language).toBe('ts')
    expect(index?.entry).toBe(true)
    expect(index?.exports).toEqual(expect.arrayContaining(['Opts', 'run', 'VERSION']))
    expect(index?.imports).toEqual(expect.arrayContaining(['./helper.js', 'node:fs']))
    expect(scan.modules.some((m) => m.path.startsWith('node_modules/'))).toBe(false)
    // Non-source files are counted in categories but never become modules.
    expect(scan.modules.some((m) => m.path === 'notes.txt')).toBe(false)
  })

  it('extracts read/write/network points with file:line', async () => {
    const scan = await scanProject(sample())
    const reads = scan.ioPoints.filter((p) => p.kind === 'read_file')
    const networks = scan.ioPoints.filter((p) => p.kind === 'network')
    expect(reads.some((p) => p.file === 'services/alpha/src/index.ts' && p.line === 5)).toBe(true)
    expect(networks.some((p) => p.file === 'services/alpha/src/index.ts' && p.line === 6)).toBe(
      true,
    )
    expect(reads[0]?.snippet).toContain('readFileSync')
  })

  it('honours the module cap and marks the result truncated', async () => {
    const scan = await scanProject(sample(), { maxModules: 1 })
    expect(scan.modules).toHaveLength(1)
    expect(scan.truncated).toBe(true)
  })

  it('depth 1 collapses grouped directories into one category', async () => {
    const scan = await scanProject(sample(), { depth: 1 })
    expect(scan.categories.map((c) => c.name)).toContain('services')
    expect(categoryOf('services/alpha/src/index.ts', 1)).toBe('services')
    expect(categoryOf('services/alpha/src/index.ts', 2)).toBe('services/alpha')
  })

  it('rejects a missing directory', async () => {
    await expect(scanProject(path.join(tmpdir(), 'waw-init-missing-xyz'))).rejects.toThrow(
      /not a directory/,
    )
  })
})

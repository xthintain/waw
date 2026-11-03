import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installClawhub,
  parseClawhubRef,
  resolveClawhub,
} from '../src/business/plugin-hub/clawhub-install'
import type { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'
import type { StoredPluginHubEntry } from '../src/business/plugin-hub/plugin-hub-store'
import { buildZip, type ZipFixtureEntry } from './helpers/zip-fixture'

let work: string
let installRoot: string

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'waw-clawhub-install-'))
  installRoot = join(work, 'plugins')
  mkdirSync(installRoot, { recursive: true })
  process.env.PLUGIN_INSTALL_ROOT = installRoot
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.PLUGIN_INSTALL_ROOT
  rmSync(work, { recursive: true, force: true })
})

function makeSvc() {
  const entries: StoredPluginHubEntry[] = []
  const svc = {
    store: {
      findByName: (name: string) => entries.find((entry) => entry.name === name),
      upsert: (entry: StoredPluginHubEntry) => {
        entries.push(entry)
      },
    },
    runtime: new Map<string, { status: string; statusMessage?: string }>(),
    toHubEntry: (entry: StoredPluginHubEntry) => ({
      ...entry,
      status: 'installed' as const,
      toolCount: 0,
      tools: [],
    }),
  }
  return { svc: svc as unknown as PluginHubService, entries }
}

const SKILL_FILES: ZipFixtureEntry[] = [
  {
    path: 'SKILL.md',
    content: '---\nname: pdf\ndescription: Comprehensive PDF manipulation toolkit\n---\n\n# PDF\n',
  },
  { path: '_meta.json', content: '{"ownerId":"o1","slug":"pdf","version":"0.1.0"}' },
  { path: 'skill-card.md', content: '## Description\n\nPDF toolkit\n' },
  { path: 'scripts/extract.py', content: 'print("extract")\n' },
]

function stubClawhub(
  zip: Buffer,
  opts: { suspicious?: boolean; reference?: string } = {},
): ReturnType<typeof vi.fn> {
  const reference = opts.reference ?? 'awspace/pdf'
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/v1/download')) {
      return new Response(new Uint8Array(zip), {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      })
    }
    if (url.includes('/api/v1/search')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              install: { reference },
              displayName: 'Pdf',
              summary: 'Search summary',
              native: {
                skill: {
                  isSuspicious: Boolean(opts.suspicious),
                  stats: { downloads: 51596, stars: 66 },
                },
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response('unexpected', { status: 500 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('parseClawhubRef', () => {
  it('支持 owner/slug、clawhub: 前缀与条目 URL', () => {
    expect(parseClawhubRef('awspace/pdf')).toMatchObject({
      owner: 'awspace',
      slug: 'pdf',
      installRef: 'awspace/pdf',
    })
    expect(parseClawhubRef('clawhub:awspace/pdf').installRef).toBe('awspace/pdf')
    const fromUrl = parseClawhubRef('https://clawhub.ai/awspace/skills/pdf')
    expect(fromUrl).toMatchObject({ owner: 'awspace', slug: 'pdf' })
    expect(fromUrl.pageUrl).toContain('/awspace/skills/pdf')
  })

  it('拒绝非法引用', () => {
    expect(() => parseClawhubRef('awspace')).toThrow(/owner\/slug/)
    expect(() => parseClawhubRef('../etc/passwd')).toThrow()
    expect(() => parseClawhubRef('awspace/pdf/extra')).toThrow(/owner\/slug/)
  })
})

describe('clawhub-install', () => {
  it('预览：返回 SKILL.md 摘要、文件清单与官方元数据', async () => {
    stubClawhub(buildZip(SKILL_FILES))
    const result = await resolveClawhub({ ref: 'awspace/pdf' })
    expect(result.preview).toMatchObject({
      owner: 'awspace',
      slug: 'pdf',
      name: 'pdf',
      description: 'Comprehensive PDF manipulation toolkit',
      version: '0.1.0',
      downloads: 51596,
      stars: 66,
      suspicious: false,
    })
    expect(result.preview.files).toEqual(
      expect.arrayContaining(['SKILL.md', 'scripts/extract.py', '_meta.json']),
    )
    expect(result.preview.skillMd).toContain('# PDF')
  })

  it('安装：落到 data/plugins/<id> 并登记为 clawhub skill 书', async () => {
    stubClawhub(buildZip(SKILL_FILES))
    const { svc, entries } = makeSvc()
    const entry = await installClawhub(svc, { ref: 'clawhub:awspace/pdf' })

    expect(entry).toMatchObject({ kind: 'skill', name: 'pdf', status: 'installed' })
    expect(entries).toHaveLength(1)
    const config = entries[0]!.config as {
      path: string
      source?: string
      clawhubRef?: string
      clawhubVersion?: string
      files?: string[]
    }
    expect(config.source).toBe('clawhub')
    expect(config.clawhubRef).toBe('awspace/pdf')
    expect(config.clawhubVersion).toBe('0.1.0')
    expect(config.files?.[0]).toBe('SKILL.md')
    expect(existsSync(join(config.path, 'SKILL.md'))).toBe(true)
    expect(existsSync(join(config.path, 'scripts', 'extract.py'))).toBe(true)
    expect(readFileSync(join(config.path, 'scripts', 'extract.py'), 'utf8')).toContain('extract')
    expect(readdirSync(installRoot).filter((name) => name.startsWith('.'))).toEqual([])
  })

  it('拒绝 ClawHub 标记为可疑的 skill', async () => {
    stubClawhub(buildZip(SKILL_FILES), { suspicious: true })
    const { svc, entries } = makeSvc()
    await expect(installClawhub(svc, { ref: 'awspace/pdf' })).rejects.toThrow(/可疑/)
    expect(entries).toHaveLength(0)
  })

  it('缺 SKILL.md 的包拒绝安装', async () => {
    stubClawhub(buildZip([{ path: 'README.md', content: '# nope' }]))
    await expect(resolveClawhub({ ref: 'awspace/pdf' })).rejects.toThrow(/SKILL\.md/)
  })

  it('拒绝含路径穿越的压缩包', async () => {
    stubClawhub(buildZip([...SKILL_FILES, { path: '../evil.sh', content: 'rm -rf /' }]))
    await expect(resolveClawhub({ ref: 'awspace/pdf' })).rejects.toThrow(/路径穿越/)
  })

  it('嵌套书根：只取 SKILL.md 所在目录', async () => {
    stubClawhub(
      buildZip([
        { path: 'pdf/SKILL.md', content: '---\nname: nested-pdf\n---\n# Nested\n' },
        { path: 'pdf/notes.md', content: 'notes\n' },
        { path: 'other/README.md', content: 'skip\n' },
      ]),
    )
    const { svc, entries } = makeSvc()
    await installClawhub(svc, { ref: 'awspace/pdf' })
    const config = entries[0]!.config as { path: string; files?: string[] }
    expect(entries[0]!.name).toBe('nested-pdf')
    expect(readdirSync(config.path).sort()).toEqual(['SKILL.md', 'notes.md'])
    expect(existsSync(join(config.path, 'other'))).toBe(false)
  })
})

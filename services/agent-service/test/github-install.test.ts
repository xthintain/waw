import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as tar from 'tar'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installGithub, resolveGithub } from '../src/business/plugin-hub/github-install'
import type { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'
import type { StoredPluginHubEntry } from '../src/business/plugin-hub/plugin-hub-store'

let work: string
let installRoot: string

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'waw-github-install-'))
  installRoot = join(work, 'plugins')
  mkdirSync(installRoot, { recursive: true })
  process.env.PLUGIN_INSTALL_ROOT = installRoot
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.PLUGIN_INSTALL_ROOT
  rmSync(work, { recursive: true, force: true })
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function buildTarball(rootName: string, files: Record<string, string>): Promise<Buffer> {
  const src = join(work, 'src')
  rmSync(src, { recursive: true, force: true })
  mkdirSync(src, { recursive: true })
  for (const [path, content] of Object.entries(files)) {
    const full = join(src, rootName, path)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  const file = join(work, `${rootName}.tar.gz`)
  await tar.c({ gzip: true, file, cwd: src }, [rootName])
  return readFileSync(file)
}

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

const REPO_META = {
  full_name: 'acme/books',
  description: 'a book of skills',
  default_branch: 'main',
  stargazers_count: 12,
  pushed_at: '2026-10-01T00:00:00Z',
  language: 'Markdown',
  license: { spdx_id: 'MIT' },
  topics: ['skills'],
}

const TREE = {
  tree: [
    { path: 'README.md', type: 'blob' },
    { path: 'skills', type: 'tree' },
    { path: 'skills/pdf', type: 'tree' },
    { path: 'skills/pdf/SKILL.md', type: 'blob' },
    { path: 'skills/pdf/references', type: 'tree' },
    { path: 'skills/pdf/references/spec.md', type: 'blob' },
    { path: 'skills/xlsx/SKILL.md', type: 'blob' },
  ],
}

function stubGithub(tarball: Buffer) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('https://codeload.github.com/')) {
        return new Response(new Uint8Array(tarball))
      }
      if (url.includes('/git/trees/')) return jsonResponse(TREE)
      if (url.endsWith('/repos/acme/books')) return jsonResponse(REPO_META)
      if (url.includes('raw.githubusercontent.com')) {
        if (url.endsWith('/README.md')) return new Response('# Books\nreadme text')
        if (url.endsWith('/skills/pdf/SKILL.md')) {
          return new Response('---\nname: pdf\ndescription: Work with PDF files\n---\n\n# PDF\n')
        }
        return new Response('not found', { status: 404 })
      }
      return new Response('unexpected', { status: 500 })
    }),
  )
}

describe('github-install', () => {
  it('预览：返回仓库元数据、SKILL.md 候选与目录', async () => {
    stubGithub(await buildTarball('books-main', { 'README.md': '# Books' }))
    const result = await resolveGithub({ ref: 'acme/books' })
    expect(result.preview).toMatchObject({
      fullName: 'acme/books',
      stars: 12,
      license: 'MIT',
      defaultBranch: 'main',
      readme: '# Books\nreadme text',
    })
    expect(result.ref).toBeUndefined()
    expect(result.preview.skillCandidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dir: 'skills/pdf',
          name: 'pdf',
          description: 'Work with PDF files',
        }),
        expect.objectContaining({ skillMd: 'skills/xlsx/SKILL.md' }),
      ]),
    )
    expect(result.preview.subdirs).toEqual(
      expect.arrayContaining([{ dir: 'skills', hasSkills: true }]),
    )
  })

  it('安装子目录 skill 书：tarball 解包 → 分类 → 落盘并登记', async () => {
    const tarball = await buildTarball('books-main', {
      'README.md': '# Books',
      'skills/pdf/SKILL.md': '---\nname: pdf\ndescription: Work with PDF files\n---\n',
      'skills/pdf/references/spec.md': '# spec',
    })
    stubGithub(tarball)
    const { svc, entries } = makeSvc()

    const entry = await installGithub(svc, { ref: 'acme/books', subdir: 'skills/pdf' })

    expect(entry.kind).toBe('skill')
    expect(entry.name).toBe('pdf')
    expect(entry.config).toMatchObject({
      source: 'github',
      githubRepo: 'acme/books',
      githubRef: 'main',
      subdir: 'skills/pdf',
      files: ['SKILL.md', 'references/spec.md'],
    })
    expect(entries).toHaveLength(1)
    const installed = entry.config as { installPath: string }
    expect(readFileSync(join(installed.installPath, 'SKILL.md'), 'utf8')).toContain('name: pdf')
    expect(existsSync(join(installed.installPath, 'references/spec.md'))).toBe(true)
    // 临时下载目录清理
    expect(existsSync(join(installRoot, '.incoming'))).toBe(false)
  })

  it('纯 MCP 仓库拒绝安装并引导走 npm', async () => {
    const tarball = await buildTarball('mcp-main', {
      'package.json': JSON.stringify({ name: 'mcp-thing', bin: { 'mcp-thing': 'index.js' } }),
    })
    stubGithub(tarball)
    const { svc, entries } = makeSvc()

    await expect(installGithub(svc, { ref: 'acme/books' })).rejects.toThrow(/MCP server/)
    expect(entries).toHaveLength(0)
    expect(existsSync(join(installRoot, '.incoming'))).toBe(false)
  })
})

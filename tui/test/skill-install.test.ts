/**
 * installSkill: the two network channels, and the refusals that matter.
 *
 * Every case stubs `fetch`; nothing here touches GitHub or ClawHub. The point of
 * these tests is what lands on disk and what is rejected BEFORE it lands.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installSkill, slugify } from '../src/plugin-hub/skill-book/install.js'
import type { PluginServer } from '../src/plugin-hub/types.js'
import { buildZip, type ZipFixtureEntry } from './helpers/zip-fixture.js'

const SKILL_MD = '---\nname: pdf\ndescription: Work with PDF files\n---\n\n# PDF\n\nUse qpdf.\n'

function zip(entries: ZipFixtureEntry[]): Response {
  return new Response(buildZip(entries), {
    headers: { 'content-type': 'application/zip' },
  })
}

function stubFetch(handler: (url: string) => Response | Promise<Response>) {
  const spy = vi.fn(async (input: string | URL | Request) => handler(String(input)))
  vi.stubGlobal('fetch', spy)
  return spy
}

let skillsDir: string

beforeEach(() => {
  skillsDir = mkdtempSync(join(tmpdir(), 'waw-skill-install-'))
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.CLAWHUB_ZIP_MAX_MB
  delete process.env.GITHUB_ZIP_MAX_MB
})

function deps(servers: PluginServer[] = []) {
  return { hub: { listServers: () => servers }, skillsDir }
}

describe('installSkill — GitHub', () => {
  it('strips the codeload top directory and installs the requested subdirectory', async () => {
    const spy = stubFetch(() =>
      zip([
        { path: 'skills-main/skills/pdf/SKILL.md', content: SKILL_MD },
        { path: 'skills-main/skills/pdf/reference.md', content: 'forms' },
        { path: 'skills-main/README.md', content: 'acme' },
      ]),
    )

    const installed = await installSkill(deps(), {
      source: 'github',
      ref: 'acme/skills/skills/pdf@main',
    })

    expect(spy.mock.calls[0]?.[0]).toBe('https://codeload.github.com/acme/skills/zip/main')
    expect(installed.id).toBe('pdf')
    expect(installed.result).toMatchObject({
      ok: true,
      name: 'pdf',
      kind: 'skill',
      source: 'github',
      ref: 'acme/skills/skills/pdf@main',
      files: ['SKILL.md', 'reference.md'],
      description: 'Work with PDF files',
    })
    expect(installed.server).toMatchObject({
      transport: 'file',
      origin: 'skill',
      skill: { githubRepo: 'acme/skills', githubRef: 'main', subdir: 'skills/pdf' },
    })
    expect(readFileSync(join(skillsDir, 'pdf', 'SKILL.md'), 'utf8')).toContain('# PDF')
    expect(readFileSync(join(skillsDir, 'pdf', 'reference.md'), 'utf8')).toBe('forms')
    expect(existsSync(join(skillsDir, '.incoming'))).toBe(false)
  })

  it('installs a repository-root book', async () => {
    stubFetch(() => zip([{ path: 'pdf-main/SKILL.md', content: SKILL_MD }]))
    const installed = await installSkill(deps(), { source: 'github', ref: 'acme/pdf' })
    expect(installed.server.skill).toMatchObject({ githubRepo: 'acme/pdf' })
    expect(existsSync(join(skillsDir, 'pdf', 'SKILL.md'))).toBe(true)
  })

  it('refuses a repository that is not a skill book and points at npm', async () => {
    stubFetch(() => zip([{ path: 'mcp-main/README.md', content: 'not a book' }]))
    await expect(installSkill(deps(), { source: 'github', ref: 'acme/mcp' })).rejects.toThrow(
      'plugin::install ref=<package>',
    )
  })

  it('surfaces a missing repository or branch', async () => {
    stubFetch(() => new Response('nope', { status: 404, statusText: 'Not Found' }))
    await expect(installSkill(deps(), { source: 'github', ref: 'acme/gone' })).rejects.toThrow(
      'GitHub 上未找到仓库或分支',
    )
  })
})

describe('installSkill — ClawHub', () => {
  const search = (over: Record<string, unknown> = {}): Response =>
    new Response(
      JSON.stringify({
        results: [{ install: { reference: 'awspace/pdf' }, displayName: 'PDF', ...over }],
      }),
      { headers: { 'content-type': 'application/json' } },
    )

  it('installs and records the version from _meta.json', async () => {
    stubFetch((url) =>
      url.includes('/api/v1/download')
        ? zip([
            { path: 'SKILL.md', content: SKILL_MD },
            { path: '_meta.json', content: '{"version":"0.1.0"}' },
          ])
        : search(),
    )

    const installed = await installSkill(deps(), { source: 'clawhub', ref: 'clawhub:awspace/pdf' })

    expect(installed.result).toMatchObject({
      source: 'clawhub',
      ref: 'awspace/pdf',
      version: '0.1.0',
      files: ['SKILL.md', '_meta.json'],
    })
    expect(installed.server.skill).toMatchObject({
      clawhubRef: 'awspace/pdf',
      clawhubVersion: '0.1.0',
      clawhubUrl: 'https://clawhub.ai/awspace/skills/pdf',
    })
  })

  it('refuses a skill ClawHub flags as suspicious, even when install is called directly', async () => {
    stubFetch((url) =>
      url.includes('/api/v1/download')
        ? zip([{ path: 'SKILL.md', content: SKILL_MD }])
        : search({ native: { skill: { isSuspicious: true } } }),
    )

    await expect(installSkill(deps(), { source: 'clawhub', ref: 'awspace/pdf' })).rejects.toThrow(
      '标记为可疑',
    )
    expect(existsSync(join(skillsDir, 'pdf'))).toBe(false)
  })

  it('rejects a non-ZIP response', async () => {
    stubFetch(
      () =>
        new Response('<html>login</html>', {
          headers: { 'content-type': 'text/html' },
        }),
    )
    await expect(installSkill(deps(), { source: 'clawhub', ref: 'awspace/pdf' })).rejects.toThrow(
      '非 ZIP 内容',
    )
  })

  it('enforces the download size cap while streaming', async () => {
    process.env.CLAWHUB_ZIP_MAX_MB = '0.001'
    const noisy = randomBytes(3_000).toString('hex')
    stubFetch((url) =>
      url.includes('/api/v1/download')
        ? zip([{ path: 'SKILL.md', content: noisy }])
        : new Response(JSON.stringify({ results: [] }), { status: 200 }),
    )
    await expect(installSkill(deps(), { source: 'clawhub', ref: 'awspace/pdf' })).rejects.toThrow(
      /过大|超过上限/,
    )
  })

  it('refuses an archive without SKILL.md', async () => {
    stubFetch((url) =>
      url.includes('/api/v1/download')
        ? zip([{ path: 'README.md', content: 'no book' }])
        : new Response(JSON.stringify({ results: [] }), { status: 200 }),
    )
    await expect(installSkill(deps(), { source: 'clawhub', ref: 'awspace/pdf' })).rejects.toThrow(
      'SKILL.md',
    )
  })
})

describe('installSkill — unsafe archive paths and slugs', () => {
  it('refuses Win32 alias segments, reserved devices, colons and backslash traversal', async () => {
    for (const bad of [
      '.. /evil.md',
      'foo./evil.md',
      'foo /evil.md',
      'nested/NUL',
      'CON.txt',
      'a:b',
      '..\\evil.md',
    ]) {
      stubFetch(() =>
        zip([
          { path: 'SKILL.md', content: SKILL_MD },
          { path: bad, content: 'x' },
        ]),
      )
      await expect(
        installSkill(deps(), { source: 'clawhub', ref: 'clawhub:awspace/pdf' }),
        bad,
      ).rejects.toThrow()
      expect(existsSync(join(skillsDir, 'pdf'))).toBe(false)
      expect(existsSync(join(skillsDir, '.incoming'))).toBe(false)
    }
  })

  it('slugify never leaves a trailing dot after truncation and rejects device names', () => {
    const truncated = slugify(`${'a'.repeat(59)}.tail`)
    expect(truncated).toBe('a'.repeat(59))
    expect(truncated).not.toMatch(/[.]$/)
    expect(slugify('CON')).toBe('')
    expect(slugify('NUL.txt')).toBe('')
    expect(slugify('normal-name')).toBe('normal-name')
  })
})

describe('installSkill — refusals shared by both channels', () => {
  it('refuses an archive entry that escapes the book directory', async () => {
    stubFetch(() =>
      zip([
        { path: 'SKILL.md', content: SKILL_MD },
        { path: '../evil.md', content: 'x' },
      ]),
    )
    await expect(installSkill(deps(), { source: 'clawhub', ref: 'awspace/pdf' })).rejects.toThrow()
    expect(existsSync(join(skillsDir, 'pdf'))).toBe(false)
  })

  it('refuses an id or display name already taken by another server', async () => {
    stubFetch(() => zip([{ path: 'SKILL.md', content: SKILL_MD }]))
    const existing: PluginServer = {
      id: 'pdf',
      name: 'pdf',
      transport: 'stdio',
      command: 'node',
      origin: 'config',
    }
    await expect(
      installSkill(deps([existing]), { source: 'clawhub', ref: 'awspace/pdf' }),
    ).rejects.toThrow('已被占用')
  })
})

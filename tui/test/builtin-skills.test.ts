/**
 * The shipped skill books: seeding them into the user's skills directory.
 *
 * Everything the rest of the program does with a skill book — the prompt index,
 * `skill::read`, the `/plugins` switch — is reused unchanged. What is new here is
 * only the boot step that puts the books on disk and declares them, so the cases
 * below are all about that step's edges: a second boot, a directory that is not
 * ours, an old version, a parked book, and a machine where none of it works.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  BUILTIN_SKILLS_VERSION,
  BUILTIN_SKILL_IDS,
  readBuiltinBooks,
  resolveBuiltinSkillsSource,
} from '../src/plugin-hub/skill-book/builtin.js'
import { ensureBuiltinSkillBooks } from '../src/plugin-hub/skill-book/seed.js'
import { formatSkillPromptSection } from '../src/plugin-hub/skill-book/read.js'
import { PluginStore } from '../src/plugin-hub/store.js'
import type { ServerStatus } from '../src/plugin-hub/types.js'

const sourceDir = resolveBuiltinSkillsSource()

function fresh(): { root: string; skillsDir: string; storePath: string } {
  const root = mkdtempSync(join(tmpdir(), 'waw-builtin-'))
  const skillsDir = join(root, 'skills')
  mkdirSync(skillsDir, { recursive: true })
  return { root, skillsDir, storePath: join(root, 'plugins.json') }
}

function statusFromStore(store: PluginStore): ServerStatus[] {
  return store.list().map((s) => ({
    id: s.id,
    name: s.name,
    state: 'active',
    transport: s.transport,
    toolCount: 0,
    pids: [],
    enabled: !store.disabledIds().includes(s.id),
    origin: s.origin,
    ...(s.skill ? { skill: s.skill } : {}),
  }))
}

describe('ensureBuiltinSkillBooks', () => {
  it('writes every shipped book and declares it on the first boot', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const { skillsDir, storePath } = fresh()
    const res = ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir })

    expect(res.seeded).toEqual([...BUILTIN_SKILL_IDS])
    expect(res.skipped).toEqual([])
    for (const id of BUILTIN_SKILL_IDS) {
      expect(existsSync(join(skillsDir, id, 'SKILL.md')), id).toBe(true)
      const marker = JSON.parse(readFileSync(join(skillsDir, id, '.builtin.json'), 'utf8')) as {
        version: number
      }
      expect(marker.version).toBe(BUILTIN_SKILLS_VERSION)
    }

    const store = new PluginStore(storePath)
    // Manifest order, not alphabetical: the prompt index truncates at 25, and the
    // stage books have to survive that cap.
    expect(store.list().map((s) => s.id)).toEqual([...BUILTIN_SKILL_IDS])
    for (const s of store.list()) {
      expect(s.transport).toBe('file')
      expect(s.origin).toBe('skill')
      expect(s.skill?.source).toBe('builtin')
      expect(s.skill?.files).toContain('SKILL.md')
    }
  })

  it('is a no-op on the second boot: no file writes, no rewritten declarations', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const { skillsDir, storePath } = fresh()
    ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir })
    const markerBefore = readFileSync(join(skillsDir, 'waw-tools', '.builtin.json'), 'utf8')
    const storeBefore = readFileSync(storePath, 'utf8')

    const res = ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir })
    expect(res.seeded).toEqual([])
    // The marker carries `seededAt`; an equal string means it was not rewritten.
    expect(readFileSync(join(skillsDir, 'waw-tools', '.builtin.json'), 'utf8')).toBe(markerBefore)
    expect(readFileSync(storePath, 'utf8')).toBe(storeBefore)
  })

  it('leaves a user book of the same id completely alone', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const { skillsDir, storePath } = fresh()
    const mine = join(skillsDir, 'waw-tools')
    mkdirSync(mine, { recursive: true })
    writeFileSync(join(mine, 'SKILL.md'), '---\nname: waw-tools\ndescription: mine\n---\nmy book\n')

    const res = ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir })
    expect(res.skipped).toContain('waw-tools')
    expect(readFileSync(join(mine, 'SKILL.md'), 'utf8')).toContain('my book')
    expect(existsSync(join(mine, '.builtin.json'))).toBe(false)
    // Not declared either: advertising a book we did not write would point the
    // model at content the program cannot refresh.
    expect(new PluginStore(storePath).get('waw-tools')).toBeUndefined()
  })

  it('replaces an older version and bumps its marker', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const { skillsDir, storePath } = fresh()
    const dir = join(skillsDir, 'waw-tools')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), 'stale text\n')
    writeFileSync(
      join(dir, '.builtin.json'),
      JSON.stringify({ id: 'waw-tools', version: BUILTIN_SKILLS_VERSION - 1, seededAt: '' }),
    )

    const res = ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir })
    expect(res.seeded).toContain('waw-tools')
    const text = readFileSync(join(dir, 'SKILL.md'), 'utf8')
    expect(text).not.toContain('stale text')
    expect(text).toBe(readBuiltinBooks(sourceDir).find((b) => b.id === 'waw-tools')!.text)
    const marker = JSON.parse(readFileSync(join(dir, '.builtin.json'), 'utf8')) as {
      version: number
    }
    expect(marker.version).toBe(BUILTIN_SKILLS_VERSION)
  })

  it('keeps a parked book parked: the off-decision survives seeding', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const { skillsDir, storePath } = fresh()
    writeFileSync(storePath, JSON.stringify({ servers: [], disabled: ['waw-tools'] }, null, 2))

    const res = ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir })
    expect(res.seeded).toContain('waw-tools')
    const store = new PluginStore(storePath)
    // Declared (so the registry can list it and offer to switch it back on)…
    expect(store.get('waw-tools')).toBeDefined()
    // …and still off, which is the bug `upsert` would have introduced.
    expect(store.disabledIds()).toContain('waw-tools')
    const section = formatSkillPromptSection(statusFromStore(store))
    expect(section).not.toContain('waw-tools')
  })

  it('returns skipped instead of throwing when the source is missing', () => {
    const { skillsDir, storePath } = fresh()
    const res = ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir: null })
    expect(res.seeded).toEqual([])
    expect(res.skipped).toEqual([...BUILTIN_SKILL_IDS])
    expect(existsSync(storePath)).toBe(false)
  })

  it('returns skipped instead of throwing when the skills dir cannot be written', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const { root, storePath } = fresh()
    const notADir = join(root, 'not-a-dir')
    writeFileSync(notADir, 'x')
    const res = ensureBuiltinSkillBooks({
      skillsDir: notADir,
      storePath,
      sourceDir,
    })
    expect(res.seeded).toEqual([])
    expect(res.skipped).toEqual([...BUILTIN_SKILL_IDS])
  })

  it('lists every shipped book in manifest order for the prompt index', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const { skillsDir, storePath } = fresh()
    ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir })
    const section = formatSkillPromptSection(statusFromStore(new PluginStore(storePath)))
    // The index budget covers the whole shipped set: every builtin book must be
    // discoverable, including the task-chain playbooks.
    expect(BUILTIN_SKILL_IDS.length).toBeGreaterThanOrEqual(33)
    expect(BUILTIN_SKILL_IDS).toContain('waw-workflow')
    for (const id of BUILTIN_SKILL_IDS) expect(section, id).toContain(`id: ${id}`)
    const listed = BUILTIN_SKILL_IDS.map((id) =>
      section.split('\n').findIndex((l) => l.includes(`id: ${id}`)),
    )
    expect([...listed].sort((a, b) => a - b)).toEqual(listed)
    expect(section).toContain('[builtin]')
    expect(section).not.toContain('未列出')
  })

  it('ships the core guides and the nine task-chain playbooks with a description', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const books = readBuiltinBooks(sourceDir)
    const ids = books.map((b) => b.id)
    expect(ids.slice(0, 3)).toEqual(['waw-tools', 'waw-workflow', 'waw-plugins'])
    expect(ids.slice(-9)).toEqual([
      'waw-playbook-onboard',
      'waw-playbook-diagnose',
      'waw-playbook-deliver',
      'waw-playbook-deep-change',
      'waw-playbook-build-spec',
      'waw-playbook-verify-release',
      'waw-playbook-observe',
      'waw-playbook-orchestrate',
      'waw-playbook-preflight-audit',
    ])
    for (const book of books.filter((b) => b.id.startsWith('waw-playbook-'))) {
      expect(book.name).toBe(book.id)
      expect(book.description, book.id).toBeTruthy()
      // A playbook is a chain, not a stub: it must carry steps and an exit.
      expect(book.text).toContain('## ')
      expect(book.text.length).toBeGreaterThan(1_000)
    }
    const workflow = books.find((b) => b.id === 'waw-workflow')!
    expect(workflow.description).toBeTruthy()
    expect(workflow.text).toContain('workflow::patch_template')
  })
})

describe('resolveBuiltinSkillsSource', () => {
  it('finds the packaged skills directory from this source tree', () => {
    expect(sourceDir).not.toBeNull()
    expect(existsSync(join(sourceDir!, 'waw-tools', 'SKILL.md'))).toBe(true)
  })

  it('finds it from a built dist layout as well', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-pkg-'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@waw/tui' }))
    mkdirSync(join(root, 'skills', 'waw-tools'), { recursive: true })
    writeFileSync(join(root, 'skills', 'waw-tools', 'SKILL.md'), '# x\n')
    const dist = join(root, 'dist', 'plugin-hub', 'skill-book')
    mkdirSync(dist, { recursive: true })

    const url = pathToFileURL(join(dist, 'builtin.js')).href
    expect(resolveBuiltinSkillsSource(url)).toBe(join(root, 'skills'))
  })

  it('returns null outside an @waw/tui package rather than guessing', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-pkg-'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'someone-else' }))
    mkdirSync(join(root, 'skills'), { recursive: true })
    const url = pathToFileURL(join(root, 'dist', 'plugin-hub', 'skill-book', 'builtin.js')).href
    expect(resolveBuiltinSkillsSource(url)).toBeNull()
  })
})

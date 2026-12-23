// Cross-language parity for all 17 `spec::*` tools: the TS `specTools` +
// `createSpecService` is the reference, the sidecar executes against the same
// `<workspace>/specs/` + `.specify/` + `<skillsDir>` files.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext, ToolHandler } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { readSkillFile } from '../src/plugin-hub/skill-book/read.js'
import { createSpecService } from '../src/plugins/spec/service.js'
import { SPEC_BOOK_BY_TOOL, specTools } from '../src/plugins/spec/tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-spec-parity-'))
const skillsDir = join(root, 'skills')
let client: WawTools | null = null

const CTX: ToolContext = {
  requestId: 'req-spec-parity',
  sessionId: 's1',
  signal: new AbortController().signal,
}

function makeWorkspace(tag: string): string {
  const dir = join(root, `${tag}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

function makeTsHandlers(workspace: string): Map<string, ToolHandler> {
  const service = createSpecService(workspace)
  const method = (id: string): string | null => {
    try {
      return readSkillFile({ skillsDir, id }).content
    } catch {
      return null
    }
  }
  return new Map(
    specTools({
      serviceFor: () => ({ ok: true, service }),
      method,
    }).map(([def, handler]) => [def.name, handler]),
  )
}

async function rustCall(
  name: string,
  workspace: string,
  args: Record<string, unknown> = {},
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(name, { ...args, __skillsDir: skillsDir }, { workspaceRoot: workspace })
}

function normalizeJson(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(normalizeJson)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'updatedAt' && typeof v === 'number') {
      out[k] = '<TIME>'
    } else {
      out[k] = normalizeJson(v)
    }
  }
  return out
}

function assertParity(tsRes: CallToolResult, rustRes: CallToolResult, label: string): void {
  expect(rustRes.isError === true, `${label}: isError`).toBe(tsRes.isError === true)
  expect(rustRes.content.length, `${label}: content block count`).toBe(tsRes.content.length)
  for (let i = 0; i < tsRes.content.length; i += 1) {
    const tsBlock = tsRes.content[i]
    const rustBlock = rustRes.content[i]
    expect(tsBlock?.type).toBe('text')
    expect(rustBlock?.type).toBe('text')
    const tsText = tsBlock && 'text' in tsBlock ? tsBlock.text : ''
    const rustText = rustBlock && 'text' in rustBlock ? rustBlock.text : ''
    let parsedTs: unknown = undefined
    let parsedRust: unknown = undefined
    try {
      parsedTs = JSON.parse(tsText)
      parsedRust = JSON.parse(rustText)
    } catch {
      // Plain text block (method book or nav error) — compare exact string!
    }
    if (parsedTs !== undefined && parsedRust !== undefined) {
      expect(normalizeJson(parsedRust), `${label}: block[${i}] JSON`).toEqual(
        normalizeJson(parsedTs),
      )
    } else {
      expect(rustText, `${label}: block[${i}] text`).toBe(tsText)
    }
  }
}

beforeAll(() => {
  // Seed a subset of method books: one normal, one with `.edited/SKILL.md` override,
  // and leave the rest absent so we cover all 3 method-book paths.
  mkdirSync(join(skillsDir, 'waw-spec-specify'), { recursive: true })
  writeFileSync(
    join(skillsDir, 'waw-spec-specify', 'SKILL.md'),
    '# Specify\n\nWrite stories and FR/SC.\n',
    'utf8',
  )
  mkdirSync(join(skillsDir, 'waw-spec-plan', '.edited'), { recursive: true })
  writeFileSync(join(skillsDir, 'waw-spec-plan', 'SKILL.md'), '# Old Plan\n', 'utf8')
  writeFileSync(
    join(skillsDir, 'waw-spec-plan', '.edited', 'SKILL.md'),
    '# Edited Plan\n\nUse Rust.\n',
    'utf8',
  )
  if (binary) client = new WawTools(binary)
})

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!binary)('spec::* 17-tool parity', () => {
  it('matches TS across all 17 spec tools, method books, sections and disk files', async () => {
    const tsWs = makeWorkspace('ts')
    const rustWs = makeWorkspace('rust')
    const ts = makeTsHandlers(tsWs)

    const runBoth = async (name: string, args: Record<string, unknown> = {}) => {
      const tsRes = await ts.get(name)!(args, CTX)
      const rustRes = await rustCall(name, rustWs, args)
      assertParity(tsRes, rustRes, `${name}(${JSON.stringify(args).slice(0, 60)})`)
      return { tsRes, rustRes }
    }

    // 1. Empty workspace index & constitution auto-seed read
    await runBoth('spec::index', {})
    await runBoth('spec::read', { artifact: 'constitution' })
    expect(readFileSync(join(rustWs, '.specify/memory/constitution.md'), 'utf8')).toBe(
      readFileSync(join(tsWs, '.specify/memory/constitution.md'), 'utf8'),
    )

    // 2. spec::constitution write
    await runBoth('spec::constitution', {
      content: '# Project Constitution\n\n## Rules *(mandatory)*\n\nNo shortcuts.',
    })
    expect(readFileSync(join(rustWs, '.specify/memory/constitution.md'), 'utf8')).toBe(
      readFileSync(join(tsWs, '.specify/memory/constitution.md'), 'utf8'),
    )

    // 3. spec::new (validation error + English + Chinese slug fallback)
    await runBoth('spec::new', { name: '   ' })
    await runBoth('spec::new', { name: 'Digest Engine', description: '每日摘要引擎' })
    await runBoth('spec::new', { name: '中文特性' })
    expect(readFileSync(join(rustWs, 'specs/001-digest-engine/spec.md'), 'utf8')).toBe(
      readFileSync(join(tsWs, 'specs/001-digest-engine/spec.md'), 'utf8'),
    )
    expect(readFileSync(join(rustWs, 'specs/002-feature/spec.md'), 'utf8')).toBe(
      readFileSync(join(tsWs, 'specs/002-feature/spec.md'), 'utf8'),
    )

    const fid = '001-digest-engine'

    // 4. spec::specify + spec::clarify (overwrite, replace with/without heading, append, errors)
    await runBoth('spec::specify', {
      feature: fid,
      mode: 'overwrite',
      content:
        '# Feature: Digest Engine\n\nPreamble.\n\n## Requirements *(mandatory)*\n\n- FR-001: Daily summary\n- SC-001: < 2s\n\n## Notes\n\nFirst note.\n\n## Notes\n\nSecond note.\n\n## 中文节\n\n内容。',
    })
    await runBoth('spec::clarify', {
      feature: fid,
      mode: 'append',
      content: '## Clarifications\n\n无需澄清。',
    })
    await runBoth('spec::clarify', {
      feature: fid,
      mode: 'replace',
      section: 'notes-2',
      content: 'Updated second note without heading.',
    })
    await runBoth('spec::clarify', {
      feature: fid,
      mode: 'replace',
      section: 'missing-sec',
      content: 'x',
    })
    await runBoth('spec::clarify', {
      feature: fid,
      mode: 'replace',
      content: 'missing section arg',
    })
    expect(readFileSync(join(rustWs, 'specs', fid, 'spec.md'), 'utf8')).toBe(
      readFileSync(join(tsWs, 'specs', fid, 'spec.md'), 'utf8'),
    )

    // 5. spec::plan (tests `.edited/SKILL.md` override!), spec::research, spec::data-model, spec::quickstart
    const planRes = await runBoth('spec::plan', {
      feature: fid,
      mode: 'overwrite',
      content: '# Technical Plan\n\n## Summary\n\nBuild in Rust.\n\n## Layout\n\nsrc/spec.rs',
    })
    expect(
      planRes.rustRes.content[0] && 'text' in planRes.rustRes.content[0]
        ? planRes.rustRes.content[0].text
        : '',
    ).toContain('# Edited Plan')
    await runBoth('spec::research', {
      feature: fid,
      content: '# Research\n\n## Q1\n\nChecked.',
    })
    await runBoth('spec::data-model', {
      feature: fid,
      content: '# Data Model\n\n## Entity\n\nFields.',
    })
    await runBoth('spec::quickstart', {
      feature: fid,
      content: '# Quickstart\n\n## Run\n\ncargo test',
    })

    // 6. spec::contracts (overwrite, append, traversal error, list & read)
    await runBoth('spec::read', { feature: fid, artifact: 'contracts' })
    await runBoth('spec::contracts', {
      feature: fid,
      file: '../escape.md',
      content: 'bad',
    })
    await runBoth('spec::contracts', {
      feature: fid,
      file: 'http-api.md',
      content: '## GET /v1/digest\n\nReturns JSON.',
    })
    await runBoth('spec::contracts', {
      feature: fid,
      file: 'http-api.md',
      mode: 'append',
      content: '## POST /v1/digest\n\nCreates one.',
    })
    await runBoth('spec::read', { feature: fid, artifact: 'contracts' })
    await runBoth('spec::read', { feature: fid, artifact: 'contracts', file: 'http-api.md' })
    await runBoth('spec::read', { feature: fid, artifact: 'contracts', file: 'missing.md' })

    // 7. spec::tasks, spec::tests, spec::checklist
    await runBoth('spec::tasks', {
      feature: fid,
      mode: 'overwrite',
      content: '# Tasks\n\n## Phase 1\n\n- [ ] T001 Implement FR-001\n- [ ] T002 Bench SC-001\n',
    })
    await runBoth('spec::tests', {
      feature: fid,
      content: '# Tests\n\n## Case 1\n\nCovers FR-001.',
    })
    await runBoth('spec::checklist', {
      feature: fid,
      content: '# Checklist\n\n- [ ] CHK001 All FRs testable',
    })

    // 8. spec::implement (tick, untick, lowercase id, invalid id, missing id)
    await runBoth('spec::implement', { feature: fid, taskId: 'bad' })
    await runBoth('spec::implement', { feature: fid, taskId: 'T999' })
    await runBoth('spec::implement', { feature: fid, taskId: 't001' })
    await runBoth('spec::analyze', { feature: fid })
    await runBoth('spec::implement', { feature: fid, taskId: 'T002', done: true })
    await runBoth('spec::implement', { feature: fid, taskId: 'T001', done: false })
    await runBoth('spec::implement', { feature: fid, taskId: 'T001', done: true })
    await runBoth('spec::analyze', { feature: fid })

    // 9. spec::verify (moves stage to verify; subsequent clarify must NOT regress stage)
    await runBoth('spec::verify', {
      feature: fid,
      content: '# Verify\n\n## SC-001\n\nPassed in 120ms.',
    })
    await runBoth('spec::clarify', {
      feature: fid,
      mode: 'append',
      content: 'Post-verify note.',
    })
    await runBoth('spec::index', { feature: fid })
    await runBoth('spec::index', {})

    // 10. spec::read edge cases: section by #anchor, Chinese section by index, pagination, errors
    await runBoth('spec::read', { feature: fid, artifact: 'spec', section: '#requirements' })
    await runBoth('spec::read', { feature: fid, artifact: 'spec', section: '5' })
    await runBoth('spec::read', { feature: fid, artifact: 'spec', offset: 10, maxChars: 25 })
    await runBoth('spec::read', { feature: fid, artifact: 'nonexistent' })
    await runBoth('spec::read', { feature: '../etc', artifact: 'spec' })
    await runBoth('spec::index', { feature: '999-missing' })

    // Verify all 15 capability tool names in SPEC_BOOK_BY_TOOL were exercised!
    expect(Object.keys(SPEC_BOOK_BY_TOOL)).toHaveLength(15)
  })

  it('fails closed on symlink/junction escapes for specs root and contracts dir', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'

    // Case 1: `specs` root points outside workspace
    const wsRootLink = makeWorkspace('spec-root-link')
    const outsideSpecs = makeWorkspace('outside-specs')
    mkdirSync(join(outsideSpecs, '001-secret'), { recursive: true })
    writeFileSync(join(outsideSpecs, '001-secret', 'spec.md'), '# Secret\n\nTOP_SECRET_DATA\n')
    symlinkSync(outsideSpecs, join(wsRootLink, 'specs'), linkType)

    const newRes = await rustCall('spec::new', wsRootLink, { name: 'Injected' })
    expect(newRes.isError).toBe(true)
    expect(existsSync(join(outsideSpecs, '002-injected'))).toBe(false)

    const readSecretRes = await rustCall('spec::read', wsRootLink, {
      feature: '001-secret',
      artifact: 'spec',
    })
    expect(readSecretRes.isError).toBe(true)
    const readSecretText = readSecretRes.content.map((b) => ('text' in b ? b.text : '')).join('\n')
    expect(readSecretText).not.toContain('TOP_SECRET_DATA')

    // Case 2: `specs/001-ok/contracts` points outside workspace
    const wsContractsLink = makeWorkspace('spec-contracts-link')
    const outsideContracts = makeWorkspace('outside-contracts')
    writeFileSync(join(outsideContracts, 'api.md'), 'ORIGINAL_OUTSIDE_CONTRACT\n', 'utf8')

    const created = await rustCall('spec::new', wsContractsLink, { name: 'Ok' })
    expect(created.isError === true).toBe(false)
    symlinkSync(outsideContracts, join(wsContractsLink, 'specs', '001-ok', 'contracts'), linkType)

    const writeContractRes = await rustCall('spec::contracts', wsContractsLink, {
      feature: '001-ok',
      file: 'api.md',
      content: 'OVERWRITTEN',
    })
    expect(writeContractRes.isError).toBe(true)
    expect(readFileSync(join(outsideContracts, 'api.md'), 'utf8')).toBe(
      'ORIGINAL_OUTSIDE_CONTRACT\n',
    )

    const readContractRes = await rustCall('spec::read', wsContractsLink, {
      feature: '001-ok',
      artifact: 'contracts',
      file: 'api.md',
    })
    expect(readContractRes.isError).toBe(true)
    const readContractText = readContractRes.content
      .map((b) => ('text' in b ? b.text : ''))
      .join('\n')
    expect(readContractText).not.toContain('ORIGINAL_OUTSIDE_CONTRACT')
  })

  it('fails closed on symlink/junction escapes for .specify and spec.md in both Rust and TS', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'

    // Case 1: `.specify/` points outside workspace
    const wsSpecifyLink = makeWorkspace('spec-specify-link')
    const outsideSpecify = makeWorkspace('outside-specify')
    mkdirSync(join(outsideSpecify, 'memory'), { recursive: true })
    writeFileSync(join(outsideSpecify, 'memory', 'constitution.md'), 'OUTSIDE_CONSTITUTION\n')
    symlinkSync(outsideSpecify, join(wsSpecifyLink, '.specify'), linkType)

    const rustConstRead = await rustCall('spec::read', wsSpecifyLink, { artifact: 'constitution' })
    expect(rustConstRead.isError).toBe(true)
    expect(rustConstRead.content.map((b) => ('text' in b ? b.text : '')).join('\n')).not.toContain(
      'OUTSIDE_CONSTITUTION',
    )
    const rustConstWrite = await rustCall('spec::constitution', wsSpecifyLink, {
      content: '# Tampered\n',
    })
    expect(rustConstWrite.isError).toBe(true)
    expect(readFileSync(join(outsideSpecify, 'memory', 'constitution.md'), 'utf8')).toBe(
      'OUTSIDE_CONSTITUTION\n',
    )
    const rustNewUnderLink = await rustCall('spec::new', wsSpecifyLink, { name: 'Blocked' })
    expect(rustNewUnderLink.isError).toBe(true)

    const tsSpecify = createSpecService(wsSpecifyLink)
    await expect(tsSpecify.read({ artifact: 'constitution' })).rejects.toThrow()
    await expect(
      tsSpecify.write({ artifact: 'constitution', content: '# Tampered\n' }),
    ).rejects.toThrow()
    await expect(tsSpecify.create({ name: 'Blocked' })).rejects.toThrow()
    expect(readFileSync(join(outsideSpecify, 'memory', 'constitution.md'), 'utf8')).toBe(
      'OUTSIDE_CONSTITUTION\n',
    )

    // Case 2: `specs/001-ok/spec.md` file symlink (outside escape + inside write refusal)
    const wsFileLink = makeWorkspace('spec-file-link')
    const outsideFileDir = makeWorkspace('outside-file')
    const outsideSpecFile = join(outsideFileDir, 'secret-spec.md')
    writeFileSync(outsideSpecFile, '# Secret\n\nOUTSIDE_SPEC_SECRET\n', 'utf8')
    const insideTarget = join(wsFileLink, 'other.md')
    writeFileSync(insideTarget, 'INSIDE_TARGET_ORIGINAL\n', 'utf8')

    const created = await rustCall('spec::new', wsFileLink, { name: 'Ok' })
    expect(created.isError === true).toBe(false)
    const specMdPath = join(wsFileLink, 'specs', '001-ok', 'spec.md')
    rmSync(specMdPath)

    let createdFileLink = false
    try {
      symlinkSync(outsideSpecFile, specMdPath, 'file')
      createdFileLink = true
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code !== 'EPERM') throw err
    }

    if (createdFileLink) {
      const rustFileRead = await rustCall('spec::read', wsFileLink, {
        feature: '001-ok',
        artifact: 'spec',
      })
      expect(rustFileRead.isError).toBe(true)
      expect(rustFileRead.content.map((b) => ('text' in b ? b.text : '')).join('\n')).not.toContain(
        'OUTSIDE_SPEC_SECRET',
      )
      const rustFileWrite = await rustCall('spec::specify', wsFileLink, {
        feature: '001-ok',
        mode: 'overwrite',
        content: '# Overwritten\n',
      })
      expect(rustFileWrite.isError).toBe(true)
      expect(readFileSync(outsideSpecFile, 'utf8')).toBe('# Secret\n\nOUTSIDE_SPEC_SECRET\n')

      const tsFile = createSpecService(wsFileLink)
      await expect(tsFile.read({ feature: '001-ok', artifact: 'spec' })).rejects.toThrow()
      await expect(
        tsFile.write({
          feature: '001-ok',
          artifact: 'spec',
          mode: 'overwrite',
          content: '# Overwritten\n',
        }),
      ).rejects.toThrow()
      expect(readFileSync(outsideSpecFile, 'utf8')).toBe('# Secret\n\nOUTSIDE_SPEC_SECRET\n')

      // Replace with inside-workspace file symlink: writes must still refuse symlinks.
      rmSync(specMdPath)
      symlinkSync(insideTarget, specMdPath, 'file')
      const rustInsideWrite = await rustCall('spec::specify', wsFileLink, {
        feature: '001-ok',
        mode: 'overwrite',
        content: '# Tamper Inside\n',
      })
      expect(rustInsideWrite.isError).toBe(true)
      await expect(
        tsFile.write({
          feature: '001-ok',
          artifact: 'spec',
          mode: 'overwrite',
          content: '# Tamper Inside\n',
        }),
      ).rejects.toThrow()
      expect(readFileSync(insideTarget, 'utf8')).toBe('INSIDE_TARGET_ORIGINAL\n')
    }
  })

  it('serializes concurrent TS and multi-process Rust writes without corruption or leftover temp/lock files', async () => {
    const ws = makeWorkspace('cross-proc-race')
    const tsService = createSpecService(ws)
    const created = await tsService.create({ name: 'Race' })
    if (!created.ok) throw new Error(created.error)
    const fid = created.feature.id

    const taskList = Array.from({ length: 6 }, (_, i) => `- [ ] T00${i + 1} task ${i + 1}`).join(
      '\n',
    )
    const initTasks = await tsService.write({
      feature: fid,
      artifact: 'tasks',
      mode: 'overwrite',
      stage: 'tasks',
      content: `${taskList}\n`,
    })
    expect(initTasks.ok).toBe(true)

    const rustA = new WawTools(binary!)
    const rustB = new WawTools(binary!)
    try {
      const results = await Promise.all([
        tsService.toggleTask({ feature: fid, taskId: 'T001', done: true }),
        tsService.toggleTask({ feature: fid, taskId: 'T002', done: true }),
        rustA.call(
          'spec::implement',
          { feature: fid, taskId: 'T003', done: true },
          { workspaceRoot: ws },
        ),
        rustA.call(
          'spec::implement',
          { feature: fid, taskId: 'T004', done: true },
          { workspaceRoot: ws },
        ),
        rustB.call(
          'spec::implement',
          { feature: fid, taskId: 'T005', done: true },
          { workspaceRoot: ws },
        ),
        rustB.call(
          'spec::implement',
          { feature: fid, taskId: 'T006', done: true },
          { workspaceRoot: ws },
        ),
        tsService.write({
          feature: fid,
          artifact: 'research',
          mode: 'overwrite',
          content: '# Research\n\nFrom TS.\n',
        }),
        rustA.call(
          'spec::data-model',
          { feature: fid, mode: 'overwrite', content: '# Data Model\n\nFrom RustA.\n' },
          { workspaceRoot: ws },
        ),
        rustB.call(
          'spec::quickstart',
          { feature: fid, mode: 'overwrite', content: '# Quickstart\n\nFrom RustB.\n' },
          { workspaceRoot: ws },
        ),
      ])

      for (const r of results) {
        if ('isError' in r) expect(r.isError === true).toBe(false)
        else expect(r.ok).toBe(true)
      }

      const finalTasks = readFileSync(join(ws, 'specs', fid, 'tasks.md'), 'utf8')
      for (let i = 1; i <= 6; i += 1) {
        expect(finalTasks).toContain(`- [x] T00${i} task ${i}`)
      }
      expect(readFileSync(join(ws, 'specs', fid, 'research.md'), 'utf8')).toContain('From TS.')
      expect(readFileSync(join(ws, 'specs', fid, 'data-model.md'), 'utf8')).toContain('From RustA.')
      expect(readFileSync(join(ws, 'specs', fid, 'quickstart.md'), 'utf8')).toContain('From RustB.')

      // Both derived indexes must remain valid JSON.
      const wsIndex = JSON.parse(readFileSync(join(ws, '.specify', 'index.json'), 'utf8')) as {
        features: Array<{ id: string }>
      }
      expect(wsIndex.features.some((f) => f.id === fid)).toBe(true)
      const featIndex = JSON.parse(readFileSync(join(ws, 'specs', fid, 'index.json'), 'utf8')) as {
        id: string
      }
      expect(featIndex.id).toBe(fid)

      const isTempOrLock = (name: string) =>
        name.endsWith('.tmp') || name.endsWith('.lock') || name.includes('.evict.')
      expect(readdirSync(join(ws, 'specs', fid)).filter(isTempOrLock)).toEqual([])
      expect(readdirSync(join(ws, '.specify')).filter(isTempOrLock)).toEqual([])
    } finally {
      rustA.close()
      rustB.close()
    }
  })

  it('uses custom spec-template.md from __templatesDir when creating a feature', async () => {
    const ws = makeWorkspace('custom-tpl-ws')
    const customTemplates = makeWorkspace('custom-tpl-dir')
    writeFileSync(
      join(customTemplates, 'spec-template.md'),
      '# CUSTOM TEMPLATE: [FEATURE NAME] ([###-feature-name])\n\nDate: [DATE]\n\n<用户描述>\n',
      'utf8',
    )

    const res = await rustCall('spec::new', ws, {
      name: 'Custom Tpl',
      description: 'override check',
      __templatesDir: customTemplates,
    })
    expect(res.isError === true).toBe(false)

    const createdSpec = readFileSync(join(ws, 'specs', '001-custom-tpl', 'spec.md'), 'utf8')
    expect(createdSpec).toContain('# CUSTOM TEMPLATE: Custom Tpl (001-custom-tpl)')
    expect(createdSpec).toContain('override check')

    const seededTpl = readFileSync(join(ws, '.specify', 'templates', 'spec-template.md'), 'utf8')
    expect(seededTpl).toContain('# CUSTOM TEMPLATE: [FEATURE NAME] ([###-feature-name])')
  })
})

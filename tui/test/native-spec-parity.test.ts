// Direct Rust contract tests for all 17 `spec::*` tools: executes directly
// against the `waw-tools` sidecar and verifies `<workspace>/specs/` +
// `.specify/` disk output, section anchors, UTF-16 slicing, method-book
// `.edited/SKILL.md` two-block responses, symlink/junction escapes,
// cross-process concurrency with `createSpecService`, and custom templates.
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
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { createSpecService } from '../src/plugins/spec/service.js'
import { SPEC_BOOK_BY_TOOL } from '../src/plugins/spec/tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-spec-contract-'))
const skillsDir = join(root, 'skills')
let client: WawTools | null = null

function makeWorkspace(tag: string): string {
  const dir = join(root, `${tag}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

async function rustCall(
  name: string,
  workspace: string,
  args: Record<string, unknown> = {},
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(name, { ...args, __skillsDir: skillsDir }, { workspaceRoot: workspace })
}

function blockTexts(res: CallToolResult): string[] {
  return res.content.map((block) => (block.type === 'text' ? block.text : ''))
}

function payloadOf(res: CallToolResult): Record<string, unknown> {
  const texts = blockTexts(res)
  const raw = texts[texts.length - 1] ?? '{}'
  return JSON.parse(raw) as Record<string, unknown>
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

describe.skipIf(!binary)('spec::* 17-tool contract', () => {
  it('exercises all 17 spec tools, method books, sections, UTF-16 slicing and disk files', async () => {
    const ws = makeWorkspace('rust')
    const exercised = new Set<string>()
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      exercised.add(name)
      return rustCall(name, ws, args)
    }

    // 1. Empty workspace index & constitution auto-seed read
    const emptyIdx = await call('spec::index', {})
    expect(emptyIdx.isError).not.toBe(true)
    expect(payloadOf(emptyIdx)).toMatchObject({ ok: true, index: { features: [], version: 1 } })

    const seededConst = await call('spec::read', { artifact: 'constitution' })
    expect(seededConst.isError).not.toBe(true)
    const seededConstOnDisk = readFileSync(join(ws, '.specify/memory/constitution.md'), 'utf8')
    expect(seededConstOnDisk.length).toBeGreaterThan(0)

    // 2. spec::constitution write
    const constWrite = await call('spec::constitution', {
      content: '# Project Constitution\n\n## Rules *(mandatory)*\n\nNo shortcuts.',
    })
    expect(constWrite.isError).not.toBe(true)
    expect(readFileSync(join(ws, '.specify/memory/constitution.md'), 'utf8')).toContain(
      'No shortcuts.',
    )

    // 3. spec::new (validation error + English + Chinese slug fallback)
    const badNew = await call('spec::new', { name: '   ' })
    expect(badNew.isError).toBe(true)

    const engNew = await call('spec::new', { name: 'Digest Engine', description: '每日摘要引擎' })
    expect(engNew.isError).not.toBe(true)
    const engTexts = blockTexts(engNew)
    expect(engTexts).toHaveLength(2)
    expect(engTexts[0]).toContain('# Specify')
    expect(readFileSync(join(ws, 'specs/001-digest-engine/spec.md'), 'utf8')).toContain(
      '每日摘要引擎',
    )

    const zhNew = await call('spec::new', { name: '中文特性' })
    expect(zhNew.isError).not.toBe(true)
    expect(existsSync(join(ws, 'specs/002-feature/spec.md'))).toBe(true)

    const fid = '001-digest-engine'

    // 4. spec::specify + spec::clarify (overwrite, replace, append, errors)
    const specifyRes = await call('spec::specify', {
      feature: fid,
      mode: 'overwrite',
      content:
        '# Feature: Digest Engine\n\nPreamble.\n\n## Requirements *(mandatory)*\n\n- FR-001: Daily summary\n- SC-001: < 2s\n\n## Notes\n\nFirst note.\n\n## Notes\n\nSecond note.\n\n## 中文节\n\n内容。🚀end',
    })
    expect(specifyRes.isError).not.toBe(true)
    expect(blockTexts(specifyRes)).toHaveLength(2)
    expect(blockTexts(specifyRes)[0]).toContain('Write stories and FR/SC.')

    const clarifyAppend = await call('spec::clarify', {
      feature: fid,
      mode: 'append',
      content: '## Clarifications\n\n无需澄清。',
    })
    expect(clarifyAppend.isError).not.toBe(true)

    const clarifyReplace = await call('spec::clarify', {
      feature: fid,
      mode: 'replace',
      section: 'notes-2',
      content: 'Updated second note without heading.',
    })
    expect(clarifyReplace.isError).not.toBe(true)
    const specAfterClarify = readFileSync(join(ws, 'specs', fid, 'spec.md'), 'utf8')
    expect(specAfterClarify).toContain('Updated second note without heading.')
    expect(specAfterClarify).toContain('无需澄清。')

    expect(
      (
        await call('spec::clarify', {
          feature: fid,
          mode: 'replace',
          section: 'missing-sec',
          content: 'x',
        })
      ).isError,
    ).toBe(true)
    expect(
      (await call('spec::clarify', { feature: fid, mode: 'replace', content: 'no section' }))
        .isError,
    ).toBe(true)

    // 5. spec::plan (tests `.edited/SKILL.md` two-block override!), research, data-model, quickstart
    const planRes = await call('spec::plan', {
      feature: fid,
      mode: 'overwrite',
      content: '# Technical Plan\n\n## Summary\n\nBuild in Rust.\n\n## Layout\n\nsrc/spec.rs',
    })
    expect(planRes.isError).not.toBe(true)
    const planBlocks = blockTexts(planRes)
    expect(planBlocks).toHaveLength(2)
    expect(planBlocks[0]).toContain('# Edited Plan')
    expect(planBlocks[0]).not.toContain('# Old Plan')
    expect(JSON.parse(planBlocks[1] ?? '{}')).toMatchObject({ ok: true })

    expect(
      (await call('spec::research', { feature: fid, content: '# Research\n\n## Q1\n\nChecked.' }))
        .isError,
    ).not.toBe(true)
    expect(
      (
        await call('spec::data-model', {
          feature: fid,
          content: '# Data Model\n\n## Entity\n\nFields.',
        })
      ).isError,
    ).not.toBe(true)
    expect(
      (
        await call('spec::quickstart', {
          feature: fid,
          content: '# Quickstart\n\n## Run\n\ncargo test',
        })
      ).isError,
    ).not.toBe(true)

    // 6. spec::contracts (missing dir error, traversal error, overwrite, append, list & read)
    const emptyContracts = await call('spec::read', { feature: fid, artifact: 'contracts' })
    expect(emptyContracts.isError).toBe(true)
    expect(blockTexts(emptyContracts).join('\n')).toContain('contracts 目录不存在')

    expect(
      (await call('spec::contracts', { feature: fid, file: '../escape.md', content: 'bad' }))
        .isError,
    ).toBe(true)

    expect(
      (
        await call('spec::contracts', {
          feature: fid,
          file: 'http-api.md',
          content: '## GET /v1/digest\n\nReturns JSON.',
        })
      ).isError,
    ).not.toBe(true)
    expect(
      (
        await call('spec::contracts', {
          feature: fid,
          file: 'http-api.md',
          mode: 'append',
          content: '## POST /v1/digest\n\nCreates one.',
        })
      ).isError,
    ).not.toBe(true)

    const listedContracts = await call('spec::read', { feature: fid, artifact: 'contracts' })
    expect(listedContracts.isError).not.toBe(true)
    expect(payloadOf(listedContracts)).toMatchObject({
      ok: true,
      feature: fid,
      artifact: 'contracts',
      text: '- http-api.md',
    })

    const readContract = await call('spec::read', {
      feature: fid,
      artifact: 'contracts',
      file: 'http-api.md',
    })
    expect(readContract.isError).not.toBe(true)
    expect(String(payloadOf(readContract).text ?? '')).toContain('POST /v1/digest')

    expect(
      (
        await call('spec::read', {
          feature: fid,
          artifact: 'contracts',
          file: 'missing.md',
        })
      ).isError,
    ).toBe(true)

    // 7. spec::tasks, spec::tests, spec::checklist
    expect(
      (
        await call('spec::tasks', {
          feature: fid,
          mode: 'overwrite',
          content:
            '# Tasks\n\n## Phase 1\n\n- [ ] T001 Implement FR-001\n- [ ] T002 Bench SC-001\n',
        })
      ).isError,
    ).not.toBe(true)
    expect(
      (
        await call('spec::tests', {
          feature: fid,
          content: '# Tests\n\n## Case 1\n\nCovers FR-001.',
        })
      ).isError,
    ).not.toBe(true)
    expect(
      (
        await call('spec::checklist', {
          feature: fid,
          content: '# Checklist\n\n- [ ] CHK001 All FRs testable',
        })
      ).isError,
    ).not.toBe(true)

    // 8. spec::implement (invalid/missing ids, lowercase tick, untick, retick) & spec::analyze
    expect((await call('spec::implement', { feature: fid, taskId: 'bad' })).isError).toBe(true)
    expect((await call('spec::implement', { feature: fid, taskId: 'T999' })).isError).toBe(true)
    expect((await call('spec::implement', { feature: fid, taskId: 't001' })).isError).not.toBe(true)

    const midAnalyze = await call('spec::analyze', { feature: fid })
    expect(midAnalyze.isError).not.toBe(true)
    expect(payloadOf(midAnalyze)).toMatchObject({ ok: true })

    expect(
      (await call('spec::implement', { feature: fid, taskId: 'T002', done: true })).isError,
    ).not.toBe(true)
    expect(
      (await call('spec::implement', { feature: fid, taskId: 'T001', done: false })).isError,
    ).not.toBe(true)
    expect(readFileSync(join(ws, 'specs', fid, 'tasks.md'), 'utf8')).toContain('- [ ] T001')
    expect(
      (await call('spec::implement', { feature: fid, taskId: 'T001', done: true })).isError,
    ).not.toBe(true)
    expect(readFileSync(join(ws, 'specs', fid, 'tasks.md'), 'utf8')).toContain('- [x] T001')
    expect(readFileSync(join(ws, 'specs', fid, 'tasks.md'), 'utf8')).toContain('- [x] T002')

    const finalAnalyze = await call('spec::analyze', { feature: fid })
    expect(finalAnalyze.isError).not.toBe(true)

    // 9. spec::verify (moves stage to verify; subsequent clarify must NOT regress stage)
    expect(
      (
        await call('spec::verify', {
          feature: fid,
          content: '# Verify\n\n## SC-001\n\nPassed in 120ms.',
        })
      ).isError,
    ).not.toBe(true)
    expect(
      (await call('spec::clarify', { feature: fid, mode: 'append', content: 'Post-verify note.' }))
        .isError,
    ).not.toBe(true)

    const featIdx = await call('spec::index', { feature: fid })
    expect(featIdx.isError).not.toBe(true)
    expect(payloadOf(featIdx)).toMatchObject({
      ok: true,
      index: { id: fid, stage: 'verify' },
    })

    const rootIdx = await call('spec::index', {})
    expect(rootIdx.isError).not.toBe(true)
    const rootIdxPayload = payloadOf(rootIdx) as { index?: { features?: Array<{ id: string }> } }
    expect((rootIdxPayload.index?.features ?? []).map((f) => f.id)).toEqual([
      '001-digest-engine',
      '002-feature',
    ])

    // 10. spec::read edge cases: #anchor, Chinese section index, UTF-16 slice (with surrogate pair), errors
    const reqSec = await call('spec::read', {
      feature: fid,
      artifact: 'spec',
      section: '#requirements',
    })
    expect(reqSec.isError).not.toBe(true)
    expect(String(payloadOf(reqSec).text ?? '')).toContain('FR-001')

    const zhSec = await call('spec::read', { feature: fid, artifact: 'spec', section: '5' })
    expect(zhSec.isError).not.toBe(true)
    expect(String(payloadOf(zhSec).text ?? '')).toContain('中文节')

    const sliced = await call('spec::read', {
      feature: fid,
      artifact: 'spec',
      offset: 10,
      maxChars: 25,
    })
    expect(sliced.isError).not.toBe(true)
    const slicePayload = payloadOf(sliced)
    expect(String(slicePayload.text ?? '')).toBe(specAfterClarify.slice(10, 35))

    // Surrogate-pair / UTF-16 offset slicing check (🚀 = 2 UTF-16 code units).
    const rocketIdx = specAfterClarify.indexOf('🚀')
    expect(rocketIdx).toBeGreaterThan(0)
    const rocketSlice = await call('spec::read', {
      feature: fid,
      artifact: 'spec',
      offset: rocketIdx,
      maxChars: 5,
    })
    expect(rocketSlice.isError).not.toBe(true)
    expect(String(payloadOf(rocketSlice).text ?? '')).toBe(
      specAfterClarify.slice(rocketIdx, rocketIdx + 5),
    )

    expect((await call('spec::read', { feature: fid, artifact: 'nonexistent' })).isError).toBe(true)
    expect((await call('spec::read', { feature: '../etc', artifact: 'spec' })).isError).toBe(true)
    expect((await call('spec::index', { feature: '999-missing' })).isError).toBe(true)

    // Verify all 17 spec tools (2 navigation + 15 capability tools in SPEC_BOOK_BY_TOOL) were exercised.
    expect(Object.keys(SPEC_BOOK_BY_TOOL)).toHaveLength(15)
    for (const name of ['spec::index', 'spec::read', ...Object.keys(SPEC_BOOK_BY_TOOL)]) {
      expect(exercised.has(name), `missing tool coverage: ${name}`).toBe(true)
    }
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
    expect(blockTexts(readSecretRes).join('\n')).not.toContain('TOP_SECRET_DATA')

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
    expect(blockTexts(readContractRes).join('\n')).not.toContain('ORIGINAL_OUTSIDE_CONTRACT')
  })

  it('fails closed on symlink/junction escapes for .specify and spec.md in both Rust and SpecService', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'

    // Case 1: `.specify/` points outside workspace
    const wsSpecifyLink = makeWorkspace('spec-specify-link')
    const outsideSpecify = makeWorkspace('outside-specify')
    mkdirSync(join(outsideSpecify, 'memory'), { recursive: true })
    writeFileSync(join(outsideSpecify, 'memory', 'constitution.md'), 'OUTSIDE_CONSTITUTION\n')
    symlinkSync(outsideSpecify, join(wsSpecifyLink, '.specify'), linkType)

    const rustConstRead = await rustCall('spec::read', wsSpecifyLink, { artifact: 'constitution' })
    expect(rustConstRead.isError).toBe(true)
    expect(blockTexts(rustConstRead).join('\n')).not.toContain('OUTSIDE_CONSTITUTION')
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
      expect(blockTexts(rustFileRead).join('\n')).not.toContain('OUTSIDE_SPEC_SECRET')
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

  it('serializes concurrent SpecService and multi-process Rust writes without corruption or leftover temp/lock files', async () => {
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

import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSpecService } from './service.js'

function workspace(): string {
  return mkdtempSync(join(tmpdir(), 'waw-spec-'))
}

describe('spec service', () => {
  it('scaffolds a feature from the shipped template and indexes it', async () => {
    const root = workspace()
    const service = createSpecService(root)
    const created = await service.create({ name: 'Scheduled digests', description: '每天早晨汇总' })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    expect(created.feature.id).toBe('001-scheduled-digests')
    expect(existsSync(join(root, 'specs/001-scheduled-digests/spec.md'))).toBe(true)
    expect(existsSync(join(root, '.specify/memory/constitution.md'))).toBe(true)
    expect(existsSync(join(root, '.specify/templates/spec-template.md'))).toBe(true)

    const spec = readFileSync(join(root, 'specs/001-scheduled-digests/spec.md'), 'utf8')
    expect(spec).toContain('# Feature Specification: Scheduled digests')
    expect(spec).toContain('001-scheduled-digests')
    expect(spec).not.toContain('[FEATURE NAME]')

    const index = await service.index()
    expect(index.ok).toBe(true)
    if (!index.ok) return
    expect(index.index).toMatchObject({
      version: 1,
      features: [{ id: '001-scheduled-digests', stage: 'specify', artifactCount: 1 }],
    })
  })

  it('numbers the next feature after the highest existing one', async () => {
    const service = createSpecService(workspace())
    await service.create({ name: 'one' })
    const second = await service.create({ name: 'two' })
    expect(second.ok && second.feature.id).toBe('002-two')
  })

  it('writes and reads one section without touching the rest', async () => {
    const root = workspace()
    const service = createSpecService(root)
    const created = await service.create({ name: 'demo' })
    if (!created.ok) throw new Error(created.error)
    const id = created.feature.id

    const index = await service.index(id)
    if (!index.ok || !('artifacts' in index.index)) throw new Error('no feature index')
    const artifact = index.index.artifacts[0]!
    expect(artifact.id).toBe('spec')
    expect(artifact.sections?.length).toBeGreaterThan(3)

    const written = await service.write({
      feature: id,
      artifact: 'spec',
      section: 'requirements',
      mode: 'replace',
      content: '### Functional Requirements\n\n- **FR-001**: 系统 MUST 在每天 08:00 推送汇总。\n',
      stage: 'plan',
    })
    expect(written.ok).toBe(true)
    if (!written.ok) return
    expect(written.sections.some((section) => section.anchor === 'requirements')).toBe(true)

    const read = await service.read({ feature: id, artifact: 'spec', section: 'requirements' })
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.text).toContain('FR-001')
    expect(read.text).not.toContain('Success Criteria')

    const meta = JSON.parse(readFileSync(join(root, `specs/${id}/index.json`), 'utf8')) as {
      stage: string
    }
    expect(meta.stage).toBe('plan')
  })

  it('keeps the heading when a replacement body omits it', async () => {
    const root = workspace()
    const service = createSpecService(root)
    const created = await service.create({ name: 'demo' })
    if (!created.ok) throw new Error(created.error)
    await service.write({
      feature: created.feature.id,
      artifact: 'spec',
      section: 'assumptions',
      mode: 'replace',
      content: '- 用户有稳定网络。\n',
    })
    const read = await service.read({
      feature: created.feature.id,
      artifact: 'spec',
      section: 'assumptions',
    })
    if (!read.ok) throw new Error(read.error)
    expect(read.text.startsWith('## Assumptions')).toBe(true)
  })

  it('appends an artifact and refuses to replace a missing one', async () => {
    const service = createSpecService(workspace())
    const created = await service.create({ name: 'demo' })
    if (!created.ok) throw new Error(created.error)
    const id = created.feature.id

    const missing = await service.write({
      feature: id,
      artifact: 'plan',
      section: 'summary',
      mode: 'replace',
      content: 'x',
    })
    expect(missing.ok).toBe(false)

    const appended = await service.write({
      feature: id,
      artifact: 'plan',
      mode: 'append',
      content: '## Summary\n\n一句话计划。',
    })
    expect(appended.ok).toBe(true)
    const read = await service.read({ feature: id, artifact: 'plan' })
    if (!read.ok) throw new Error(read.error)
    expect(read.text).toContain('一句话计划')
  })

  it('rejects an unknown feature with the ids that do exist', async () => {
    const service = createSpecService(workspace())
    await service.create({ name: 'demo' })
    const read = await service.read({ feature: '009-nope', artifact: 'spec' })
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.error).toContain('001-demo')
  })

  it('truncates a long read and hands back the next offset', async () => {
    const service = createSpecService(workspace())
    const created = await service.create({ name: 'demo' })
    if (!created.ok) throw new Error(created.error)
    const first = await service.read({
      feature: created.feature.id,
      artifact: 'spec',
      maxChars: 40,
    })
    if (!first.ok) throw new Error(first.error)
    expect(first.truncated).toBe(true)
    expect(first.nextOffset).toBe(40)
    const next = await service.read({
      feature: created.feature.id,
      artifact: 'spec',
      offset: first.nextOffset ?? 0,
      maxChars: 40,
    })
    if (!next.ok) throw new Error(next.error)
    expect(next.text).not.toBe(first.text)
  })

  it('seeds and reads the constitution without a feature', async () => {
    const service = createSpecService(workspace())
    const read = await service.read({ artifact: 'constitution' })
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.text).toContain('Constitution')
    const written = await service.write({
      artifact: 'constitution',
      content: '# Project Constitution\n\n## Core Principles\n\n- 一次性改动的风险优先。\n',
    })
    expect(written.ok).toBe(true)
  })
})

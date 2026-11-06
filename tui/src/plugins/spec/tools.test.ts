import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../../agent/types.js'
import { createSpecService } from './service.js'
import { specTools } from './tools.js'

const ctx: ToolContext = {
  requestId: 'spec-test',
  signal: new AbortController().signal,
  workspaceRoot: '/tmp',
}

function read(result: CallToolResult): Record<string, unknown> {
  const first = result.content[0]
  if (!first || !('text' in first)) return {}
  try {
    return JSON.parse(first.text) as Record<string, unknown>
  } catch {
    return { text: first.text }
  }
}

function harness(): (name: string, args: Record<string, unknown>) => Promise<CallToolResult> {
  const tools = new Map(
    specTools(createSpecService(mkdtempSync(join(tmpdir(), 'waw-spec-tools-')))).map(
      ([def, handler]) => [def.name, handler],
    ),
  )
  return (name, args) => {
    const handler = tools.get(name)
    if (!handler) throw new Error(`missing tool: ${name}`)
    return handler(args, ctx)
  }
}

describe('spec tools', () => {
  it('creates a feature, indexes it, writes and reads one section', async () => {
    const call = harness()

    const created = read(await call('spec::new', { name: 'digest', description: '每天汇总' }))
    const feature = created.feature as { id: string }
    expect(feature.id).toBe('001-digest')

    const list = read(await call('spec::index', {}))
    const index = list.index as { features: Array<{ id: string }> }
    expect(index.features[0]?.id).toBe('001-digest')

    const written = read(
      await call('spec::write', {
        feature: feature.id,
        artifact: 'plan',
        mode: 'overwrite',
        content: '## Summary\n\n先做存储。\n\n## Technical Context\n\nTypeScript。',
      }),
    )
    expect(written.ok).toBe(true)

    const detail = read(await call('spec::index', { feature: feature.id }))
    const artifacts = (detail.index as { artifacts: Array<{ id: string }> }).artifacts
    expect(artifacts.map((artifact) => artifact.id)).toContain('plan')

    const section = read(
      await call('spec::read', {
        feature: feature.id,
        artifact: 'plan',
        section: 'technical-context',
      }),
    )
    expect(String(section.text).trimEnd()).toBe('## Technical Context\n\nTypeScript。')
    expect(section.text).not.toContain('先做存储')
  })

  it('refuses nonsense instead of writing outside specs/', async () => {
    const call = harness()
    const traversal = await call('spec::read', { feature: '../etc', artifact: 'passwd' })
    expect(traversal.isError).toBe(true)

    const badArtifact = await call('spec::new', { name: 'ok' })
    expect(badArtifact.isError).toBeFalsy()
    const noContent = await call('spec::write', { artifact: 'plan', content: '   ' })
    expect(noContent.isError).toBe(true)
  })

  it('reads the constitution without a feature', async () => {
    const call = harness()
    const res = read(await call('spec::read', { artifact: 'constitution' }))
    expect(res.artifact).toBe('constitution')
    expect(String(res.text)).toContain('Constitution')
  })
})

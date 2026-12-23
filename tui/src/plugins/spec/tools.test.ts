import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearSessionWorkspaces, setSessionWorkspace } from '../../agent/session-workspace.js'
import type { CallToolResult, ToolContext } from '../../agent/types.js'
import { createSpecService } from './service.js'
import { SPEC_BOOK_BY_TOOL, specTools } from './tools.js'

afterEach(() => {
  clearSessionWorkspaces()
})

const BOOKS: Record<string, string> = {
  'waw-spec-specify': '# 写 spec\n只写用户故事与 FR/SC。',
  'waw-spec-plan': '# 技术计划\n写 plan.md。',
  'waw-spec-contracts': '# 接口契约\n一个接口一份文件。',
  'waw-spec-tasks': '# 任务拆分\nT### 编号。',
  'waw-spec-implement': '# 实现\n勾一项做一项。',
  'waw-spec-analyze': '# 一致性\n只报不改。',
}

function harness(root = mkdtempSync(join(tmpdir(), 'waw-spec-tools-'))): {
  root: string
  call: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>
} {
  const service = createSpecService(root)
  const tools = new Map(
    specTools({
      serviceFor: () => ({ ok: true, service }),
      method: (id) => BOOKS[id] ?? null,
    }).map(([def, handler]) => [def.name, handler]),
  )
  setSessionWorkspace('s1', { kind: 'remote', sshHost: 'h', root })
  const ctx: ToolContext = {
    requestId: 'spec-test',
    signal: new AbortController().signal,
    workspaceRoot: root,
    sessionId: 's1',
  }
  return {
    root,
    call: (name, args) => {
      const handler = tools.get(name)
      if (!handler) throw new Error(`missing tool: ${name}`)
      return handler(args, ctx)
    },
  }
}

/** Capability tools put the method book first and the JSON result second. */
function payload(result: CallToolResult): Record<string, unknown> {
  for (let i = result.content.length - 1; i >= 0; i--) {
    const block = result.content[i]
    if (!block || !('text' in block)) continue
    try {
      return JSON.parse(block.text) as Record<string, unknown>
    } catch {
      continue
    }
  }
  return {}
}

function methodText(result: CallToolResult): string {
  const first = result.content[0]
  return first && 'text' in first ? first.text : ''
}

describe('spec tools', () => {
  it('creates a feature, indexes it, writes and reads one section', async () => {
    const h = harness()

    const created = payload(await h.call('spec::new', { name: 'digest', description: '每天汇总' }))
    const feature = created.feature as { id: string }
    expect(feature.id).toBe('001-digest')
    // spec::new carries the specify book, like every capability tool.
    expect(methodText(await h.call('spec::new', { name: 'other' }))).toContain(
      '## 方法书：waw-spec-specify',
    )

    const list = payload(await h.call('spec::index', {}))
    const index = list.index as { features: Array<{ id: string }> }
    expect(index.features.map((row) => row.id)).toContain('001-digest')

    const written = payload(
      await h.call('spec::plan', {
        feature: feature.id,
        mode: 'overwrite',
        content: '## Summary\n\n先做存储。\n\n## Technical Context\n\nTypeScript。',
      }),
    )
    expect(written.ok).toBe(true)

    const detail = payload(await h.call('spec::index', { feature: feature.id }))
    const artifacts = (detail.index as { artifacts: Array<{ id: string }> }).artifacts
    expect(artifacts.map((artifact) => artifact.id)).toContain('plan')

    const section = payload(
      await h.call('spec::read', {
        feature: feature.id,
        artifact: 'plan',
        section: 'technical-context',
      }),
    )
    expect(String(section.text).trimEnd()).toBe('## Technical Context\n\nTypeScript。')
    expect(section.text).not.toContain('先做存储')
  })

  it('attaches the capability book to the result', async () => {
    const h = harness()
    const created = payload(await h.call('spec::new', { name: 'books' }))
    const id = (created.feature as { id: string }).id
    const result = await h.call('spec::plan', { feature: id, content: '## A\n\nB' })
    expect(methodText(result)).toContain('## 方法书：waw-spec-plan')
    expect(methodText(result)).toContain('# 技术计划')
    expect(SPEC_BOOK_BY_TOOL['spec::plan']).toBe('waw-spec-plan')
  })

  it('writes contracts as files and reads one back', async () => {
    const h = harness()
    const created = payload(await h.call('spec::new', { name: 'api' }))
    const id = (created.feature as { id: string }).id

    const written = payload(
      await h.call('spec::contracts', {
        feature: id,
        file: 'http-api.md',
        content: '## GET /v1/things\n\n返回列表。',
      }),
    )
    expect(written.ok).toBe(true)

    const list = payload(await h.call('spec::read', { feature: id, artifact: 'contracts' }))
    expect(String(list.text)).toContain('http-api.md')

    const one = payload(
      await h.call('spec::read', { feature: id, artifact: 'contracts', file: 'http-api.md' }),
    )
    expect(String(one.text)).toContain('GET /v1/things')

    const escape = await h.call('spec::contracts', {
      feature: id,
      file: '../evil.md',
      content: 'x',
    })
    expect(escape.isError).toBe(true)
  })

  it('ticks tasks and reports remaining coverage', async () => {
    const h = harness()
    const created = payload(await h.call('spec::new', { name: 'work' }))
    const id = (created.feature as { id: string }).id
    await h.call('spec::tasks', {
      feature: id,
      mode: 'overwrite',
      content: '- [ ] T001 做 A\n- [ ] T002 做 B\n',
    })

    const ticked = payload(await h.call('spec::implement', { feature: id, taskId: 'T001' }))
    expect(ticked).toMatchObject({ taskId: 'T001', done: true, total: 2, remaining: 1 })

    const analysis = payload(await h.call('spec::analyze', { feature: id }))
    expect(analysis.findings).toContain('还有 1 个未完成任务')
  })

  it('refuses instead of writing when the conversation is remote', async () => {
    setSessionWorkspace('r1', { kind: 'remote', sshHost: 'h', root: '/tmp' })
    const tools = new Map(
      specTools({
        serviceFor: () => ({ ok: false, error: 'spec 只作用于本地工作区' }),
        method: () => null,
      }).map(([def, handler]) => [def.name, handler]),
    )
    const handler = tools.get('spec::specify')!
    const result = await handler(
      { feature: '001-x', content: '## A' },
      {
        requestId: 'r',
        signal: new AbortController().signal,
        workspaceRoot: '/tmp',
        sessionId: 'r1',
      },
    )
    expect(result.isError).toBe(true)
    expect(methodText(result)).toContain('未找到')
  })

  it('returns a Rust-only error when invoked directly for a local workspace', async () => {
    const tools = new Map(
      specTools({
        serviceFor: () => ({
          ok: true,
          service: createSpecService(mkdtempSync(join(tmpdir(), 'waw-spec-local-'))),
        }),
        method: () => null,
      }).map(([def, handler]) => [def.name, handler]),
    )
    const handler = tools.get('spec::index')!
    const result = await handler(
      {},
      {
        requestId: 'r-local',
        signal: new AbortController().signal,
        workspaceRoot: '/tmp',
        sessionId: 'local-1',
      },
    )
    expect(result.isError).toBe(true)
    expect(methodText(result)).toContain('waw-tools')
  })

  it('refuses nonsense instead of writing outside specs/', async () => {
    const h = harness()
    const traversal = await h.call('spec::read', { feature: '../etc', artifact: 'passwd' })
    expect(traversal.isError).toBe(true)

    const bad = await h.call('spec::new', { name: 'ok' })
    expect(bad.isError).toBeFalsy()
    const noContent = await h.call('spec::plan', {
      feature: '001-ok',
      content: '   ',
    })
    expect(noContent.isError).toBe(true)
  })

  it('reads the constitution without a feature', async () => {
    const h = harness()
    const res = payload(await h.call('spec::read', { artifact: 'constitution' }))
    expect(res.artifact).toBe('constitution')
    expect(String(res.text)).toContain('Constitution')
  })
})

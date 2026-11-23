import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext, ToolHandler } from '../../agent/types.js'
import { createDesignService, type DesignService } from './service.js'
import { DESIGN_TOOL_NAMES, designTools } from './tools.js'

const roots: string[] = []
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const text = (res: CallToolResult): string =>
  res.content.map((part) => (part.type === 'text' ? part.text : '')).join('')

async function setup(): Promise<{ service: DesignService; call: ToolHandler; ctx: ToolContext }> {
  const root = mkdtempSync(join(tmpdir(), 'waw-design-tools-'))
  roots.push(root)
  const service = createDesignService(root)
  const entry = designTools({ service, method: () => null }).find(
    ([def]) => def.name === 'cmd::design::confirm_node',
  )
  if (!entry) throw new Error('cmd::design::confirm_node is not registered')
  return {
    service,
    call: entry[1],
    ctx: {
      requestId: 't',
      signal: new AbortController().signal,
      workspaceRoot: root,
      sessionId: 's1',
    },
  }
}

async function awaitingCapability(service: DesignService): Promise<string> {
  const opened = await service.open({ title: '项目' }, 's1')
  if (!opened.ok) throw new Error(opened.error)
  const module = await service.addNode({ kind: 'module', title: '模块', tag: 'tag' }, 's1')
  if (!module.ok) throw new Error(module.error)
  const moduleId = module.tree?.nodes[0]?.id
  if (!moduleId) throw new Error('module missing')
  const feature = await service.addNode(
    { parentId: moduleId, kind: 'feature', title: '功能', tag: 'tag' },
    's1',
  )
  if (!feature.ok) throw new Error(feature.error)
  const featureId = feature.tree?.nodes.find((node) => node.kind === 'feature')?.id
  if (!featureId) throw new Error('feature missing')
  const capability = await service.addNode(
    { parentId: featureId, kind: 'capability', title: '能力', tag: '验收：能跑' },
    's1',
  )
  if (!capability.ok) throw new Error(capability.error)
  const capId = capability.tree?.nodes.find((node) => node.kind === 'capability')?.id
  if (!capId) throw new Error('capability missing')
  const started = await service.startNode(capId, 's1')
  if (!started.ok) throw new Error(started.error)
  const completed = await service.completeNode({ nodeId: capId, note: '已实现' }, 's1')
  if (!completed.ok) throw new Error(completed.error)
  return capId
}

describe('cmd::design::confirm_node', () => {
  it('is advertised as a model tool and takes a nodeIds array', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-design-tools-'))
    roots.push(root)
    expect(DESIGN_TOOL_NAMES).toContain('cmd::design::confirm_node')
    const def = designTools({ service: createDesignService(root), method: () => null }).find(
      ([definition]) => definition.name === 'cmd::design::confirm_node',
    )?.[0]
    expect(def).toBeDefined()
    expect(def?.inputSchema.required).toEqual(['nodeIds'])
    expect(Object.keys(def?.inputSchema.properties ?? {})).toEqual(['nodeIds'])
  })

  it('confirms a finished node for the session', async () => {
    const { service, call, ctx } = await setup()
    const capId = await awaitingCapability(service)

    const result = await call({ nodeIds: [capId] }, ctx)
    expect(result.isError).toBe(false)
    const tree = await service.read('s1')
    expect(tree?.nodes.find((node) => node.id === capId)?.status).toBe('done')
    expect(text(result)).toContain('"confirmed": 1')
  })

  it('surfaces an unknown id as a tool error and writes nothing', async () => {
    const { service, call, ctx } = await setup()
    const capId = await awaitingCapability(service)

    const result = await call({ nodeIds: [capId, 'missing'] }, ctx)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('missing')
    const tree = await service.read('s1')
    expect(tree?.nodes.find((node) => node.id === capId)?.status).toBe('awaiting_confirmation')
  })
})

// mem::* 知识图谱记忆内置工具单测：用临时文件目录，覆盖 CRUD + 检索 + 错误分支。
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { KnowledgeGraphStore } from '../src/business/knowledge-graph.store'
import {
  registerMemoryTools,
  readGraphTool,
  searchNodesTool,
} from '../src/business/tools/builtin/memory.tools'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'

describe('KnowledgeGraphStore', () => {
  let dir: string
  let store: KnowledgeGraphStore

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-mem-test-'))
    store = new KnowledgeGraphStore(join(dir, 'memory.jsonl'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('空图读取返回空实体/关系', async () => {
    const g = await store.readGraph()
    expect(g.entities).toEqual([])
    expect(g.relations).toEqual([])
  })

  it('createEntities 后落盘 JSONL 并可读回', async () => {
    const created = await store.createEntities([
      { name: 'A', entityType: 'type-a', observations: ['obs1', 'obs2'] },
    ])
    expect(created).toHaveLength(1)
    // 重复创建被忽略
    const dup = await store.createEntities([
      { name: 'A', entityType: 'type-a', observations: ['x'] },
    ])
    expect(dup).toHaveLength(0)

    const g = await store.readGraph()
    expect(g.entities).toHaveLength(1)
    expect(g.entities[0].observations).toEqual(['obs1', 'obs2'])

    // 磁盘内容为 JSONL
    const raw = readFileSync(join(dir, 'memory.jsonl'), 'utf-8')
    expect(raw.split('\n').filter(Boolean)).toHaveLength(1)
  })

  it('addObservations 追加去重，未知实体抛错', async () => {
    await store.createEntities([{ name: 'B', entityType: 't', observations: ['a'] }])
    const res = await store.addObservations([{ entityName: 'B', contents: ['b', 'a'] }])
    expect(res[0].addedObservations).toEqual(['b'])
    await expect(store.addObservations([{ entityName: 'NOPE', contents: ['x'] }])).rejects.toThrow(
      /not found/,
    )
  })

  it('relations CRUD 与删除级联', async () => {
    await store.createEntities([
      { name: 'A', entityType: 't', observations: [] },
      { name: 'B', entityType: 't', observations: [] },
    ])
    await store.createRelations([{ from: 'A', to: 'B', relationType: 'links' }])
    let g = await store.readGraph()
    expect(g.relations).toHaveLength(1)

    await store.deleteEntities(['A'])
    g = await store.readGraph()
    expect(g.entities).toHaveLength(1)
    expect(g.relations).toHaveLength(0)
  })

  it('searchNodes 子串匹配 name/type/observation', async () => {
    await store.createEntities([
      { name: 'Alpha', entityType: '网络/代理配置', observations: ['mihomo 7897 转发'] },
      { name: 'Beta', entityType: 'other', observations: ['无关'] },
    ])
    const hit = await store.searchNodes('mihomo')
    expect(hit.entities.map((e) => e.name)).toEqual(['Alpha'])
    const byType = await store.searchNodes('代理')
    expect(byType.entities.map((e) => e.name)).toEqual(['Alpha'])
    const none = await store.searchNodes('不存在')
    expect(none.entities).toEqual([])
  })
})

describe('mem::* 工具注册与 handler', () => {
  let dir: string
  let store: KnowledgeGraphStore
  let registry: ToolRegistry

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-mem-tools-'))
    store = new KnowledgeGraphStore(join(dir, 'memory.jsonl'))
    registry = new ToolRegistry()
    registerMemoryTools(registry, store)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('9 个工具全部注册且为内置 source', () => {
    const names = registry.list().map((d) => d.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'mem::create_entities',
        'mem::create_relations',
        'mem::add_observations',
        'mem::delete_entities',
        'mem::delete_observations',
        'mem::delete_relations',
        'mem::read_graph',
        'mem::search_nodes',
        'mem::open_nodes',
      ]),
    )
    expect(registry.list().length).toBe(9)
    for (const d of registry.list()) {
      expect(d.source).toBe('builtin')
      expect(d.pluginId).toBe('hub:builtin')
    }
  })

  it('read_graph handler 返回 JSON 文本', async () => {
    await store.createEntities([{ name: 'X', entityType: 't', observations: ['o'] }])
    const handler = registry.get('mem::read_graph')!.handler
    const res = await handler({}, { requestId: 'r', signal: new AbortController().signal })
    const parsed = JSON.parse(res.content[0].text as string) as { entities: unknown[] }
    expect(parsed.entities).toHaveLength(1)
    expect(readGraphTool.name).toBe('mem::read_graph')
    expect(searchNodesTool.inputSchema.required).toContain('query')
  })

  it('search_nodes 空 query 报错', async () => {
    const handler = registry.get('mem::search_nodes')!.handler
    const res = await handler(
      { query: '   ' },
      { requestId: 'r', signal: new AbortController().signal },
    )
    expect(res.isError).toBe(true)
    expect((res.content[0].text as string).includes('query is required')).toBe(true)
  })
})

// Direct Rust contract tests for the `mem::*` knowledge-graph family.
// Asserts full CRUD/search/open semantics, deduplication, error handling,
// legacy `memory.json` import, corrupt JSONL skipping, and exact `memory.jsonl`
// byte format directly against the `waw-tools` sidecar.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-memory-'))
const rustDir = join(root, 'rust')
let client: WawTools | null = null

function file(dir: string): string | null {
  const path = join(dir, 'memory.jsonl')
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

function textOf(result: CallToolResult): string {
  return result.content[0]?.type === 'text' ? result.content[0].text : ''
}

function jsonOf(result: CallToolResult): unknown {
  return JSON.parse(textOf(result))
}

async function rustCall(
  name: string,
  args: Record<string, unknown>,
  dir = rustDir,
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(
    name,
    { ...args, __configDir: dir },
    { workspaceRoot: root, timeoutMs: 60_000 },
  )
}

beforeAll(() => {
  mkdirSync(rustDir, { recursive: true })
  client = binary ? new WawTools(binary) : null
})

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!binary)('mem::* contract', () => {
  it('supports the full CRUD/search/open sequence and exact compact JSONL storage', async () => {
    const empty = await rustCall('mem::read_graph', {})
    expect(empty.isError).not.toBe(true)
    expect(textOf(empty)).toBe('{\n  "entities": [],\n  "relations": []\n}')

    const badSearch = await rustCall('mem::search_nodes', {})
    expect(badSearch.isError).toBe(true)
    expect(jsonOf(badSearch)).toEqual({ error: 'query is required' })

    const badOpen = await rustCall('mem::open_nodes', { names: [] })
    expect(badOpen.isError).toBe(true)
    expect(jsonOf(badOpen)).toEqual({ error: 'names is required' })

    const createdEntities = await rustCall('mem::create_entities', {
      entities: [
        { name: 'Alice', entityType: 'person', observations: ['likes tea', 'likes tea'] },
        { name: 'Alice', entityType: 'person', observations: ['second duplicate'] },
        { name: 'Bob', entityType: 'person', observations: [] },
        { name: '', entityType: 'skip', observations: [] },
        { name: 'Zero', entityType: 0, observations: [1, null] },
      ],
    })
    expect(createdEntities.isError).not.toBe(true)
    expect(jsonOf(createdEntities)).toEqual([
      { name: 'Alice', entityType: 'person', observations: ['likes tea', 'likes tea'] },
      { name: 'Alice', entityType: 'person', observations: ['second duplicate'] },
      { name: 'Bob', entityType: 'person', observations: [] },
      { name: 'Zero', entityType: 0, observations: [1, null] },
    ])

    // Duplicate entity already persisted must be skipped.
    const dupCreate = await rustCall('mem::create_entities', {
      entities: [{ name: 'Alice', entityType: 'person', observations: ['ignored duplicate'] }],
    })
    expect(dupCreate.isError).not.toBe(true)
    expect(jsonOf(dupCreate)).toEqual([])

    const createdRelations = await rustCall('mem::create_relations', {
      relations: [
        { from: 'Alice', to: 'Bob', relationType: 'knows' },
        { from: 'Alice', to: 'Bob', relationType: 'knows' },
        { from: 'Bob', to: 'Alice', relationType: 'knows' },
        { from: '', to: 'Bob', relationType: 'skip' },
      ],
    })
    expect(createdRelations.isError).not.toBe(true)
    expect(jsonOf(createdRelations)).toEqual([
      { from: 'Alice', to: 'Bob', relationType: 'knows' },
      { from: 'Alice', to: 'Bob', relationType: 'knows' },
      { from: 'Bob', to: 'Alice', relationType: 'knows' },
    ])

    const addedObs = await rustCall('mem::add_observations', {
      observations: [
        { entityName: 'Alice', contents: ['likes tea', 'new obs', 'new obs'] },
        { entityName: 'Bob', contents: ['b'] },
      ],
    })
    expect(addedObs.isError).not.toBe(true)
    expect(jsonOf(addedObs)).toEqual([
      { entityName: 'Alice', addedObservations: ['new obs', 'new obs'] },
      { entityName: 'Bob', addedObservations: ['b'] },
    ])

    const missingEntity = await rustCall('mem::add_observations', {
      observations: [{ entityName: 'Nope', contents: ['x'] }],
    })
    expect(missingEntity.isError).toBe(true)
    expect(jsonOf(missingEntity)).toEqual({ error: 'Entity with name Nope not found' })

    // Verify exact JSONL byte layout (entities first, then relations, compact, no trailing newline).
    const storedAfterAdd = file(rustDir)
    expect(storedAfterAdd).toBe(
      [
        '{"type":"entity","name":"Alice","entityType":"person","observations":["likes tea","likes tea","new obs","new obs"]}',
        '{"type":"entity","name":"Alice","entityType":"person","observations":["second duplicate"]}',
        '{"type":"entity","name":"Bob","entityType":"person","observations":["b"]}',
        '{"type":"entity","name":"Zero","entityType":"0","observations":["1","null"]}',
        '{"type":"relation","from":"Alice","to":"Bob","relationType":"knows"}',
        '{"type":"relation","from":"Alice","to":"Bob","relationType":"knows"}',
        '{"type":"relation","from":"Bob","to":"Alice","relationType":"knows"}',
      ].join('\n'),
    )
    expect(storedAfterAdd?.endsWith('\n')).toBe(false)

    // Search is trimmed & case-insensitive across name, entityType, and observations.
    const searchName = await rustCall('mem::search_nodes', { query: ' ALICE ' })
    expect(searchName.isError).not.toBe(true)
    expect((jsonOf(searchName) as { entities: Array<{ name: string }> }).entities).toHaveLength(2)

    const searchType = await rustCall('mem::search_nodes', { query: 'person' })
    expect((jsonOf(searchType) as { entities: Array<{ name: string }> }).entities).toHaveLength(3)

    const searchObs = await rustCall('mem::search_nodes', { query: 'tea' })
    expect((jsonOf(searchObs) as { entities: Array<{ name: string }> }).entities).toHaveLength(1)

    const searchBlank = await rustCall('mem::search_nodes', { query: '   ' })
    expect(searchBlank.isError).toBe(true)
    expect(jsonOf(searchBlank)).toEqual({ error: 'query is required' })

    const openedBob = await rustCall('mem::open_nodes', { names: ['Bob'] })
    expect(openedBob.isError).not.toBe(true)
    expect(jsonOf(openedBob)).toEqual({
      entities: [{ name: 'Bob', entityType: 'person', observations: ['b'] }],
      relations: [
        { from: 'Alice', to: 'Bob', relationType: 'knows' },
        { from: 'Alice', to: 'Bob', relationType: 'knows' },
        { from: 'Bob', to: 'Alice', relationType: 'knows' },
      ],
    })

    const openedEmpty = await rustCall('mem::open_nodes', { names: [] })
    expect(openedEmpty.isError).toBe(true)
    expect(jsonOf(openedEmpty)).toEqual({ error: 'names is required' })

    const delObs = await rustCall('mem::delete_observations', {
      deletions: [
        { entityName: 'Alice', observations: ['new obs'] },
        { entityName: 'Missing', observations: ['x'] },
      ],
    })
    expect(delObs.isError).not.toBe(true)
    expect(textOf(delObs)).toBe('')

    const delRel = await rustCall('mem::delete_relations', {
      relations: [{ from: 'Alice', to: 'Bob', relationType: 'knows' }],
    })
    expect(delRel.isError).not.toBe(true)
    expect(textOf(delRel)).toBe('')

    const delEnt = await rustCall('mem::delete_entities', { entityNames: ['Bob'] })
    expect(delEnt.isError).not.toBe(true)
    expect(textOf(delEnt)).toBe('')

    const finalGraph = await rustCall('mem::read_graph', {})
    expect(jsonOf(finalGraph)).toEqual({
      entities: [
        { name: 'Alice', entityType: 'person', observations: ['likes tea', 'likes tea'] },
        { name: 'Alice', entityType: 'person', observations: ['second duplicate'] },
        { name: 'Zero', entityType: '0', observations: ['1', 'null'] },
      ],
      relations: [],
    })
  })

  it('imports a legacy memory.json on first read and rewrites JSONL on write', async () => {
    const legacyRust = join(root, 'legacy-rust')
    mkdirSync(legacyRust, { recursive: true })
    const legacy = JSON.stringify({
      entities: [
        { name: 'Legacy', observations: ['old'] },
        { name: 7, entityType: 'number', observations: [] },
        { entityType: 'no-name', observations: [] },
      ],
      relations: [{ from: 'Legacy', to: '7', relationType: 'rel' }],
    })
    writeFileSync(join(legacyRust, 'memory.json'), legacy)

    const readRust = await rustCall('mem::read_graph', {}, legacyRust)
    expect(readRust.isError).not.toBe(true)
    expect(jsonOf(readRust)).toEqual({
      entities: [{ name: 'Legacy', entityType: '', observations: ['old'] }],
      relations: [{ from: 'Legacy', to: '7', relationType: 'rel' }],
    })
    expect(existsSync(join(legacyRust, 'memory.jsonl'))).toBe(false)

    const createRust = await rustCall(
      'mem::create_entities',
      { entities: [{ name: 'New', entityType: 'thing', observations: [] }] },
      legacyRust,
    )
    expect(createRust.isError).not.toBe(true)
    expect(readFileSync(join(legacyRust, 'memory.jsonl'), 'utf8')).toBe(
      [
        '{"type":"entity","name":"Legacy","entityType":"","observations":["old"]}',
        '{"type":"entity","name":"New","entityType":"thing","observations":[]}',
        '{"type":"relation","from":"Legacy","to":"7","relationType":"rel"}',
      ].join('\n'),
    )
  })

  it('skips corrupt JSONL lines and preserves the rest', async () => {
    const corruptRust = join(root, 'corrupt-rust')
    mkdirSync(corruptRust, { recursive: true })
    const content = [
      '{"type":"entity","name":"Good","entityType":"ok","observations":["x"]}',
      '{not json',
      '{"type":"relation","from":"Good","to":"Other","relationType":"r"}',
      '{"type":"unknown","name":"Ignored"}',
    ].join('\n')
    writeFileSync(join(corruptRust, 'memory.jsonl'), content)

    const readRust = await rustCall('mem::read_graph', {}, corruptRust)
    expect(readRust.isError).not.toBe(true)
    expect(jsonOf(readRust)).toEqual({
      entities: [{ name: 'Good', entityType: 'ok', observations: ['x'] }],
      relations: [{ from: 'Good', to: 'Other', relationType: 'r' }],
    })
  })
})

// Cross-language parity for the mem::* knowledge-graph family. Both sides run
// the real TS handler and the real sidecar against independent config dirs; we
// compare the complete CallToolResult and every resulting memory.jsonl byte.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext, ToolHandler } from '../src/agent/types.js'
import type { BundledHost } from '../src/plugin/bundled.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { registerMemoryTools } from '../src/plugins/memory/tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-memory-'))
const tsDir = join(root, 'ts')
const rustDir = join(root, 'rust')
let client: WawTools | null = null
const handlers = new Map<string, ToolHandler>()

const ctx: ToolContext = {
  requestId: 'memory-parity',
  signal: new AbortController().signal,
  workspaceRoot: root,
  sessionId: 's1',
}

function file(dir: string): string | null {
  const path = join(dir, 'memory.jsonl')
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

async function tsCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const handler = handlers.get(name)
  if (!handler) throw new Error(`missing TS handler ${name}`)
  return handler(args, ctx)
}

async function rustCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(
    name,
    { ...args, __configDir: rustDir },
    { workspaceRoot: root, timeoutMs: 60_000 },
  )
}

async function step(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const ts = await tsCall(name, args)
  const rust = await rustCall(name, args)
  expect(rust, `${name} result`).toEqual(ts)
  expect(file(rustDir), `${name} memory.jsonl`).toEqual(file(tsDir))
  return ts
}

beforeAll(() => {
  mkdirSync(tsDir, { recursive: true })
  mkdirSync(rustDir, { recursive: true })
  const host = {
    tools: {
      register(_definition: unknown, handler: ToolHandler) {
        handlers.set((_definition as { name: string }).name, handler)
        return { ok: true }
      },
    },
  } as unknown as BundledHost
  const registered = registerMemoryTools(host, tsDir)
  if (!registered.ok) throw new Error(registered.reason ?? 'memory registration failed')
  client = binary ? new WawTools(binary) : null
})

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!binary)('mem::* parity', () => {
  it('matches the full CRUD/search sequence and byte-identical storage', async () => {
    expect(await step('mem::read_graph', {})).toMatchObject({
      content: [{ type: 'text', text: '{\n  "entities": [],\n  "relations": []\n}' }],
    })
    await step('mem::search_nodes', {})
    await step('mem::open_nodes', { names: [] })

    await step('mem::create_entities', {
      entities: [
        { name: 'Alice', entityType: 'person', observations: ['likes tea', 'likes tea'] },
        { name: 'Alice', entityType: 'person', observations: ['second duplicate'] },
        { name: 'Bob', entityType: 'person', observations: [] },
        { name: '', entityType: 'skip', observations: [] },
        { name: 'Zero', entityType: 0, observations: [1, null] },
      ],
    })
    await step('mem::create_entities', {
      entities: [{ name: 'Alice', entityType: 'person', observations: ['ignored duplicate'] }],
    })
    await step('mem::create_relations', {
      relations: [
        { from: 'Alice', to: 'Bob', relationType: 'knows' },
        { from: 'Alice', to: 'Bob', relationType: 'knows' },
        { from: 'Bob', to: 'Alice', relationType: 'knows' },
        { from: '', to: 'Bob', relationType: 'skip' },
      ],
    })
    await step('mem::add_observations', {
      observations: [
        { entityName: 'Alice', contents: ['likes tea', 'new obs', 'new obs'] },
        { entityName: 'Bob', contents: ['b'] },
      ],
    })
    await step('mem::add_observations', {
      observations: [{ entityName: 'Nope', contents: ['x'] }],
    })
    await step('mem::read_graph', {})
    await step('mem::search_nodes', { query: ' ALICE ' })
    await step('mem::search_nodes', { query: 'person' })
    await step('mem::search_nodes', { query: 'tea' })
    await step('mem::search_nodes', { query: '   ' })
    await step('mem::open_nodes', { names: ['Bob'] })
    await step('mem::open_nodes', { names: [] })
    await step('mem::delete_observations', {
      deletions: [
        { entityName: 'Alice', observations: ['new obs'] },
        { entityName: 'Missing', observations: ['x'] },
      ],
    })
    await step('mem::delete_relations', {
      relations: [{ from: 'Alice', to: 'Bob', relationType: 'knows' }],
    })
    await step('mem::delete_entities', { entityNames: ['Bob'] })
    await step('mem::read_graph', {})
  })

  it('imports a legacy memory.json on first read and rewrites JSONL on write', async () => {
    const legacyTs = join(root, 'legacy-ts')
    const legacyRust = join(root, 'legacy-rust')
    mkdirSync(legacyTs, { recursive: true })
    mkdirSync(legacyRust, { recursive: true })
    const legacy = JSON.stringify({
      entities: [
        { name: 'Legacy', observations: ['old'] },
        { name: 7, entityType: 'number', observations: [] },
        { entityType: 'no-name', observations: [] },
      ],
      relations: [{ from: 'Legacy', to: '7', relationType: 'rel' }],
    })
    writeFileSync(join(legacyTs, 'memory.json'), legacy)
    writeFileSync(join(legacyRust, 'memory.json'), legacy)

    const tsHost = {
      tools: {
        register(_definition: unknown, handler: ToolHandler) {
          handlers.set((_definition as { name: string }).name, handler)
          return { ok: true }
        },
      },
    } as unknown as BundledHost
    // Re-register against the legacy TS dir so its closures point at it.
    registerMemoryTools(tsHost, legacyTs)

    const readTs = await handlers.get('mem::read_graph')?.({}, ctx)
    const readRust = await client?.call(
      'mem::read_graph',
      { __configDir: legacyRust },
      { workspaceRoot: root, timeoutMs: 60_000 },
    )
    expect(readRust).toEqual(readTs)
    expect(existsSync(join(legacyRust, 'memory.jsonl'))).toBe(false)

    const createTs = await handlers.get('mem::create_entities')?.(
      { entities: [{ name: 'New', entityType: 'thing', observations: [] }] },
      ctx,
    )
    const createRust = await client?.call(
      'mem::create_entities',
      {
        entities: [{ name: 'New', entityType: 'thing', observations: [] }],
        __configDir: legacyRust,
      },
      { workspaceRoot: root, timeoutMs: 60_000 },
    )
    expect(createRust).toEqual(createTs)
    expect(readFileSync(join(legacyRust, 'memory.jsonl'), 'utf8')).toEqual(
      readFileSync(join(legacyTs, 'memory.jsonl'), 'utf8'),
    )
  })

  it('skips corrupt JSONL lines and preserves the rest', async () => {
    const corruptTs = join(root, 'corrupt-ts')
    const corruptRust = join(root, 'corrupt-rust')
    mkdirSync(corruptTs, { recursive: true })
    mkdirSync(corruptRust, { recursive: true })
    const content = [
      '{"type":"entity","name":"Good","entityType":"ok","observations":["x"]}',
      '{not json',
      '{"type":"relation","from":"Good","to":"Other","relationType":"r"}',
      '{"type":"unknown","name":"Ignored"}',
    ].join('\n')
    writeFileSync(join(corruptTs, 'memory.jsonl'), content)
    writeFileSync(join(corruptRust, 'memory.jsonl'), content)

    const tsHost = {
      tools: {
        register(_definition: unknown, handler: ToolHandler) {
          handlers.set((_definition as { name: string }).name, handler)
          return { ok: true }
        },
      },
    } as unknown as BundledHost
    registerMemoryTools(tsHost, corruptTs)
    const readTs = await handlers.get('mem::read_graph')?.({}, ctx)
    const readRust = await client?.call(
      'mem::read_graph',
      { __configDir: corruptRust },
      { workspaceRoot: root, timeoutMs: 60_000 },
    )
    expect(readRust).toEqual(readTs)
  })
})

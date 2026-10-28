import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BundledHost } from '../../plugin/bundled.js'
import type { CallToolResult, ToolDefinition, ToolHandler } from '../../agent/types.js'
import { textResult } from '../../agent/tools/_result.js'

type Entity = { name: string; entityType: string; observations: string[] }
type Relation = { from: string; to: string; relationType: string }
type Graph = { entities: Entity[]; relations: Relation[] }

/**
 * Local knowledge-graph store, semantically aligned with
 * services/agent-service/src/business/knowledge-graph.store.ts:
 * JSONL on disk (type=entity / type=relation), case-insensitive substring search,
 * duplicate observables skipped, missing-entity add fails.
 */
async function loadGraph(configDir: string): Promise<Graph> {
  const jsonl = join(configDir, 'memory.jsonl')
  try {
    const raw = await readFile(jsonl, 'utf8')
    const graph: Graph = { entities: [], relations: [] }
    for (const line of raw.split('\n')) {
      const item = line.trim()
      if (!item) continue
      try {
        const parsed = JSON.parse(item) as Record<string, unknown>
        if (parsed.type === 'entity') {
          graph.entities.push({
            name: String(parsed.name ?? ''),
            entityType: String(parsed.entityType ?? ''),
            observations: Array.isArray(parsed.observations) ? parsed.observations.map(String) : [],
          })
        } else if (parsed.type === 'relation') {
          graph.relations.push({
            from: String(parsed.from ?? ''),
            to: String(parsed.to ?? ''),
            relationType: String(parsed.relationType ?? ''),
          })
        }
      } catch {
        // Skip corrupt lines; one bad row must not hide the rest.
      }
    }
    return graph
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
    return loadLegacyGraph(configDir)
  }
}

/** TUI <0.9 wrote one JSON object to memory.json; import it on first read. */
async function loadLegacyGraph(configDir: string): Promise<Graph> {
  try {
    const raw = await readFile(join(configDir, 'memory.json'), 'utf8')
    const parsed = JSON.parse(raw) as Partial<Graph>
    // The old writer typed entityType as optional and JSON.stringify dropped it;
    // normalize here or `search_nodes` later throws on undefined.toLowerCase().
    const entities = (Array.isArray(parsed.entities) ? parsed.entities : [])
      .filter((e) => e && typeof e.name === 'string')
      .map((e) => ({
        name: String(e.name),
        entityType: String(e.entityType ?? ''),
        observations: Array.isArray(e.observations) ? e.observations.map(String) : [],
      }))
    const relations = (Array.isArray(parsed.relations) ? parsed.relations : []).map((r) => ({
      from: String(r.from ?? ''),
      to: String(r.to ?? ''),
      relationType: String(r.relationType ?? ''),
    }))
    return { entities, relations }
  } catch {
    return { entities: [], relations: [] }
  }
}

async function saveGraph(configDir: string, g: Graph): Promise<void> {
  const lines = [
    ...g.entities.map((e) =>
      JSON.stringify({
        type: 'entity',
        name: e.name,
        entityType: e.entityType,
        observations: e.observations,
      }),
    ),
    ...g.relations.map((r) =>
      JSON.stringify({
        type: 'relation',
        from: r.from,
        to: r.to,
        relationType: r.relationType,
      }),
    ),
  ]
  await mkdir(configDir, { recursive: true })
  await writeFile(join(configDir, 'memory.jsonl'), lines.join('\n'), 'utf8')
}

const SCHEMA_ENTITY = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'The name of the entity' },
    entityType: { type: 'string', description: 'The type of the entity' },
    observations: {
      type: 'array',
      items: { type: 'string' },
      description: 'An array of observation contents associated with the entity',
    },
  },
  required: ['name', 'entityType', 'observations'],
} as const

const SCHEMA_RELATION = {
  type: 'object',
  properties: {
    from: { type: 'string', description: 'The name of the entity where the relation starts' },
    to: { type: 'string', description: 'The name of the entity where the relation ends' },
    relationType: { type: 'string', description: 'The type of the relation' },
  },
  required: ['from', 'to', 'relationType'],
} as const

const TOOLS: ToolDefinition[] = [
  {
    name: 'mem::create_entities',
    description:
      'Create multiple new entities in the knowledge graph (entityType + observations). Ignores names that already exist.',
    inputSchema: {
      type: 'object',
      properties: { entities: { type: 'array', items: SCHEMA_ENTITY } },
      required: ['entities'],
    },
    usage: '向知识图谱记忆新建实体（name + entityType + observations）；重名忽略。',
    source: 'builtin',
    category: 'memory',
  },
  {
    name: 'mem::create_relations',
    description:
      'Create multiple new relations between entities in the knowledge graph (from -> to, relationType). Skips duplicates.',
    inputSchema: {
      type: 'object',
      properties: { relations: { type: 'array', items: SCHEMA_RELATION } },
      required: ['relations'],
    },
    usage: '在知识图谱记忆实体间新建有向关系；重复跳过。',
    source: 'builtin',
    category: 'memory',
  },
  {
    name: 'mem::add_observations',
    description:
      'Add new observations to existing entities in the knowledge graph. Errors if an entity is not found.',
    inputSchema: {
      type: 'object',
      properties: {
        observations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              entityName: { type: 'string', description: 'The name of the entity to add to' },
              contents: {
                type: 'array',
                items: { type: 'string' },
                description: 'An array of observation contents to add',
              },
            },
            required: ['entityName', 'contents'],
          },
        },
      },
      required: ['observations'],
    },
    usage: '给已有记忆实体追加观察条目；实体不存在报错。',
    source: 'builtin',
    category: 'memory',
  },
  {
    name: 'mem::delete_entities',
    description:
      'Delete multiple entities and their associated relations from the knowledge graph.',
    inputSchema: {
      type: 'object',
      properties: {
        entityNames: {
          type: 'array',
          items: { type: 'string' },
          description: 'An array of entity names to delete',
        },
      },
      required: ['entityNames'],
    },
    usage: '删除知识图谱记忆实体及其关联关系。',
    source: 'builtin',
    category: 'memory',
  },
  {
    name: 'mem::delete_observations',
    description: 'Delete specific observations from entities in the knowledge graph.',
    inputSchema: {
      type: 'object',
      properties: {
        deletions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              entityName: { type: 'string', description: 'The name of the entity' },
              observations: {
                type: 'array',
                items: { type: 'string' },
                description: 'The observation contents to delete',
              },
            },
            required: ['entityName', 'observations'],
          },
        },
      },
      required: ['deletions'],
    },
    usage: '删除知识图谱记忆中实体的指定观察条目。',
    source: 'builtin',
    category: 'memory',
  },
  {
    name: 'mem::delete_relations',
    description: 'Delete multiple relations from the knowledge graph.',
    inputSchema: {
      type: 'object',
      properties: {
        relations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              relationType: { type: 'string' },
            },
            required: ['from', 'to', 'relationType'],
          },
        },
      },
      required: ['relations'],
    },
    usage: '删除知识图谱记忆中的指定关系。',
    source: 'builtin',
    category: 'memory',
  },
  {
    name: 'mem::read_graph',
    description: 'Read the entire knowledge graph (all entities and relations).',
    inputSchema: { type: 'object', properties: {} },
    usage: '读取知识图谱记忆全文（实体 + 关系）。',
    source: 'builtin',
    category: 'memory',
  },
  {
    name: 'mem::search_nodes',
    description:
      'Search for nodes in the knowledge graph based on a query (case-insensitive substring match on name / entityType / observations).',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'The search query to match against entity names, types, and observation content',
        },
      },
      required: ['query'],
    },
    usage: '检索知识图谱记忆：对名称/类型/观察内容做大小写不敏感的子串匹配。',
    source: 'builtin',
    category: 'memory',
  },
  {
    name: 'mem::open_nodes',
    description: 'Open specific nodes in the knowledge graph by their names.',
    inputSchema: {
      type: 'object',
      properties: {
        names: {
          type: 'array',
          items: { type: 'string' },
          description: 'An array of entity names to retrieve',
        },
      },
      required: ['names'],
    },
    usage: '按名称打开知识图谱记忆中的指定实体及其关联。',
    source: 'builtin',
    category: 'memory',
  },
]

/** What the memory module claims, so switching it off hides exactly these. */
export const MEMORY_TOOL_NAMES: readonly string[] = TOOLS.map((t) => t.name)

export function registerMemoryTools(
  host: BundledHost,
  configDir: string,
): { ok: boolean; reason?: string } {
  const exec = async <T>(fn: () => Promise<T>): Promise<CallToolResult> => {
    try {
      return textResult(JSON.stringify(await fn(), null, 2))
    } catch (err) {
      return textResult(
        JSON.stringify({ error: err instanceof Error ? err.message : String(err) }, null, 2),
        true,
      )
    }
  }

  const defs = new Map(TOOLS.map((t) => [t.name, t]))
  const results: Array<{ ok: boolean; reason?: string }> = []
  const register = (
    name: string,
    handler: (args: Record<string, unknown>) => Promise<CallToolResult>,
  ): void => {
    const def = defs.get(name)
    if (!def) {
      results.push({ ok: false, reason: `missing memory tool definition: ${name}` })
      return
    }
    const wrapped: ToolHandler = async (args) => handler(args)
    results.push(host.tools.register(def, wrapped))
  }

  register('mem::create_entities', (args) =>
    exec(async () => {
      const graph = await loadGraph(configDir)
      const list = Array.isArray(args.entities) ? (args.entities as Entity[]) : []
      const created = list.filter(
        (e) => e?.name && !graph.entities.some((existing) => existing.name === e.name),
      )
      graph.entities.push(
        ...created.map((e) => ({
          name: String(e.name),
          entityType: String(e.entityType ?? ''),
          observations: Array.isArray(e.observations) ? e.observations.map(String) : [],
        })),
      )
      await saveGraph(configDir, graph)
      return created
    }),
  )

  register('mem::create_relations', (args) =>
    exec(async () => {
      const graph = await loadGraph(configDir)
      const list = Array.isArray(args.relations) ? (args.relations as Relation[]) : []
      const created = list.filter(
        (r) =>
          r?.from &&
          r?.to &&
          r?.relationType &&
          !graph.relations.some(
            (existing) =>
              existing.from === r.from &&
              existing.to === r.to &&
              existing.relationType === r.relationType,
          ),
      )
      graph.relations.push(
        ...created.map((r) => ({
          from: String(r.from),
          to: String(r.to),
          relationType: String(r.relationType),
        })),
      )
      await saveGraph(configDir, graph)
      return created
    }),
  )

  register('mem::add_observations', (args) =>
    exec(async () => {
      const graph = await loadGraph(configDir)
      const list = Array.isArray(args.observations)
        ? (args.observations as Array<{ entityName: string; contents: string[] }>)
        : []
      const results: Array<{ entityName: string; addedObservations: string[] }> = []
      for (const item of list) {
        const entity = graph.entities.find((e) => e.name === item.entityName)
        if (!entity) throw new Error(`Entity with name ${item.entityName} not found`)
        const contents = Array.isArray(item.contents) ? item.contents.map(String) : []
        const added = contents.filter((c) => !entity.observations.includes(c))
        entity.observations.push(...added)
        results.push({ entityName: item.entityName, addedObservations: added })
      }
      await saveGraph(configDir, graph)
      return results
    }),
  )

  // Web returns an empty text for the delete tools (the store methods are void).
  const deleted = async (mutate: (g: Graph) => void): Promise<CallToolResult> => {
    try {
      const graph = await loadGraph(configDir)
      mutate(graph)
      await saveGraph(configDir, graph)
      return textResult('')
    } catch (err) {
      return textResult(
        JSON.stringify({ error: err instanceof Error ? err.message : String(err) }, null, 2),
        true,
      )
    }
  }

  register('mem::delete_entities', (args) =>
    deleted((graph) => {
      const names = new Set((Array.isArray(args.entityNames) ? args.entityNames : []).map(String))
      graph.entities = graph.entities.filter((e) => !names.has(e.name))
      graph.relations = graph.relations.filter((r) => !names.has(r.from) && !names.has(r.to))
    }),
  )

  register('mem::delete_observations', (args) =>
    deleted((graph) => {
      const list = Array.isArray(args.deletions)
        ? (args.deletions as Array<{ entityName: string; observations: string[] }>)
        : []
      for (const d of list) {
        const entity = graph.entities.find((e) => e.name === d.entityName)
        if (!entity) continue
        const drop = new Set((d.observations ?? []).map(String))
        entity.observations = entity.observations.filter((o) => !drop.has(o))
      }
    }),
  )

  register('mem::delete_relations', (args) =>
    deleted((graph) => {
      const list = Array.isArray(args.relations) ? (args.relations as Relation[]) : []
      graph.relations = graph.relations.filter(
        (r) =>
          !list.some(
            (d) => d.from === r.from && d.to === r.to && d.relationType === r.relationType,
          ),
      )
    }),
  )

  register('mem::read_graph', () => exec(async () => loadGraph(configDir)))

  register('mem::search_nodes', (args) =>
    exec(async () => {
      const query = String(args.query ?? '').trim()
      if (!query) throw new Error('query is required')
      const graph = await loadGraph(configDir)
      const q = query.toLowerCase()
      const entities = graph.entities.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.entityType.toLowerCase().includes(q) ||
          e.observations.some((o) => o.toLowerCase().includes(q)),
      )
      const names = new Set(entities.map((e) => e.name))
      const relations = graph.relations.filter((r) => names.has(r.from) || names.has(r.to))
      return { entities, relations }
    }),
  )

  register('mem::open_nodes', (args) =>
    exec(async () => {
      const names = Array.isArray(args.names) ? args.names.map(String) : []
      if (names.length === 0) throw new Error('names is required')
      const graph = await loadGraph(configDir)
      const entities = graph.entities.filter((e) => names.includes(e.name))
      const found = new Set(entities.map((e) => e.name))
      const relations = graph.relations.filter((r) => found.has(r.from) || found.has(r.to))
      return { entities, relations }
    }),
  )

  const failed = results.find((r) => !r.ok)
  return failed ?? { ok: true }
}

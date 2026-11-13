// 知识图谱记忆内置工具：mem::*（对齐 MCP server-memory 的 9 个工具语义，无子进程直接本地读写）。
// 内置族系 category: 'memory'；无需 tool::load / 无需插件，始终在本轮 tools[] 完整可用。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import { KnowledgeGraphStore } from '@desktop/session/knowledge-graph.store'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('memory-tools', 'tool', 'basic')

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

const CATEGORY = 'memory'

export const createEntitiesTool: ToolDefinition = {
  name: 'mem::create_entities',
  description:
    'Create multiple new entities in the knowledge graph (entityType + observations). Ignores names that already exist.',
  inputSchema: {
    type: 'object',
    properties: {
      entities: {
        type: 'array',
        items: {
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
        },
      },
    },
    required: ['entities'],
  },
  usage: '向知识图谱记忆新建实体（name + entityType + observations）；重名忽略。',
  source: 'builtin',
  category: CATEGORY,
}

export const createRelationsTool: ToolDefinition = {
  name: 'mem::create_relations',
  description:
    'Create multiple new relations between entities in the knowledge graph (from -> to, relationType). Skips duplicates.',
  inputSchema: {
    type: 'object',
    properties: {
      relations: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            from: {
              type: 'string',
              description: 'The name of the entity where the relation starts',
            },
            to: { type: 'string', description: 'The name of the entity where the relation ends' },
            relationType: { type: 'string', description: 'The type of the relation' },
          },
          required: ['from', 'to', 'relationType'],
        },
      },
    },
    required: ['relations'],
  },
  usage: '在知识图谱记忆实体间新建有向关系；重复跳过。',
  source: 'builtin',
  category: CATEGORY,
}

export const addObservationsTool: ToolDefinition = {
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
  category: CATEGORY,
}

export const deleteEntitiesTool: ToolDefinition = {
  name: 'mem::delete_entities',
  description: 'Delete multiple entities and their associated relations from the knowledge graph.',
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
  category: CATEGORY,
}

export const deleteObservationsTool: ToolDefinition = {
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
  category: CATEGORY,
}

export const deleteRelationsTool: ToolDefinition = {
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
  category: CATEGORY,
}

export const readGraphTool: ToolDefinition = {
  name: 'mem::read_graph',
  description: 'Read the entire knowledge graph (all entities and relations).',
  inputSchema: { type: 'object', properties: {} },
  usage: '读取知识图谱记忆全文（实体 + 关系）。',
  source: 'builtin',
  category: CATEGORY,
}

export const searchNodesTool: ToolDefinition = {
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
  category: CATEGORY,
}

export const openNodesTool: ToolDefinition = {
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
  category: CATEGORY,
}

export function registerMemoryTools(registry: ToolRegistry, store: KnowledgeGraphStore): void {
  const wrap = (def: ToolDefinition, handler: ToolHandler) =>
    registry.register(
      {
        ...def,
        pluginId: BUILTIN_PLUGIN_ID,
        pluginName: BUILTIN_PLUGIN_NAME,
        source: 'builtin',
      },
      handler,
    )

  const exec = async <T>(name: string, fn: () => Promise<T>): Promise<CallToolResult> => {
    const t0 = Date.now()
    try {
      const data = await fn()
      log.info({ tool: name, ms: Date.now() - t0 }, 'memory tool ok')
      return textResult(data)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error({ tool: name, err: msg }, 'memory tool failed')
      return textResult({ error: msg }, true)
    }
  }

  wrap(createEntitiesTool, async (args) =>
    exec('mem::create_entities', async () => {
      const entities = Array.isArray(args.entities) ? (args.entities as never[]) : []
      return store.createEntities(entities as Parameters<typeof store.createEntities>[0])
    }),
  )

  wrap(createRelationsTool, async (args) =>
    exec('mem::create_relations', async () => {
      const relations = Array.isArray(args.relations) ? (args.relations as never[]) : []
      return store.createRelations(relations as Parameters<typeof store.createRelations>[0])
    }),
  )

  wrap(addObservationsTool, async (args) =>
    exec('mem::add_observations', async () => {
      const observations = Array.isArray(args.observations) ? (args.observations as never[]) : []
      return store.addObservations(observations as Parameters<typeof store.addObservations>[0])
    }),
  )

  wrap(deleteEntitiesTool, async (args) =>
    exec('mem::delete_entities', async () => {
      const entityNames = Array.isArray(args.entityNames) ? args.entityNames.map(String) : []
      return store.deleteEntities(entityNames)
    }),
  )

  wrap(deleteObservationsTool, async (args) =>
    exec('mem::delete_observations', async () => {
      const deletions = Array.isArray(args.deletions) ? (args.deletions as never[]) : []
      return store.deleteObservations(deletions as Parameters<typeof store.deleteObservations>[0])
    }),
  )

  wrap(deleteRelationsTool, async (args) =>
    exec('mem::delete_relations', async () => {
      const relations = Array.isArray(args.relations) ? (args.relations as never[]) : []
      return store.deleteRelations(relations as Parameters<typeof store.deleteRelations>[0])
    }),
  )

  wrap(readGraphTool, async () => exec('mem::read_graph', () => store.readGraph()))

  wrap(searchNodesTool, async (args) =>
    exec('mem::search_nodes', async () => {
      const query = String(args.query ?? '').trim()
      if (!query) throw new Error('query is required')
      return store.searchNodes(query)
    }),
  )

  wrap(openNodesTool, async (args) =>
    exec('mem::open_nodes', async () => {
      const names = Array.isArray(args.names) ? args.names.map(String) : []
      if (names.length === 0) throw new Error('names is required')
      return store.openNodes(names)
    }),
  )
}

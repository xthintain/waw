import type { BundledHost } from '../../plugin/bundled.js'
import type { ToolDefinition } from '../../agent/types.js'
import { rustOnlyHandler } from '../../agent/tools/_result.js'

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
  _configDir: string,
): { ok: boolean; reason?: string } {
  const results = TOOLS.map((def) => host.tools.register(def, rustOnlyHandler(def.name)))
  const failed = results.find((r) => !r.ok)
  return failed ?? { ok: true }
}

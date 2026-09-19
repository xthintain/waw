/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 知识图谱记忆内置工具：mem::*（8 个，对齐 MCP server-memory 语义）。
// 语义 1:1 迁自 web-agent services/agent-service/src/business/tools/memory.tools.ts
// （原版含 9 个；其中 create_entities / create_relations / add_observations /
//   delete_entities / delete_observations / delete_relations / read_graph /
//   search_nodes / open_nodes 全部迁移。原文件 count 为 9——多出的是注释里所述同集，
//   实际注册 = 9；本文件保留全部 9 个定义）。
// 纯逻辑：handler 只做参数解析 + 校验，实际读写委托给 KnowledgeGraphStoreLike
// （node 实现见 ../node/knowledgeGraphStore.ts，由接口桥注入）。
import type {
	CallToolResult,
	IToolRegistry,
	KnowledgeGraphStoreLike,
	ToolDefinition,
	ToolHandler,
} from './toolContract.js';
import { textResult } from './toolContract.js';

const CATEGORY = 'memory';

// ---------------------------------------------------------------------------
// mem::create_entities
// ---------------------------------------------------------------------------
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
};

// ---------------------------------------------------------------------------
// mem::create_relations
// ---------------------------------------------------------------------------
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
						from: { type: 'string', description: 'The name of the entity where the relation starts' },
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
};

// ---------------------------------------------------------------------------
// mem::add_observations
// ---------------------------------------------------------------------------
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
};

// ---------------------------------------------------------------------------
// mem::delete_entities
// ---------------------------------------------------------------------------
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
};

// ---------------------------------------------------------------------------
// mem::delete_observations
// ---------------------------------------------------------------------------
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
};

// ---------------------------------------------------------------------------
// mem::delete_relations
// ---------------------------------------------------------------------------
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
};

// ---------------------------------------------------------------------------
// mem::read_graph
// ---------------------------------------------------------------------------
export const readGraphTool: ToolDefinition = {
	name: 'mem::read_graph',
	description: 'Read the entire knowledge graph (all entities and relations).',
	inputSchema: { type: 'object', properties: {} },
	usage: '读取知识图谱记忆全文（实体 + 关系）。',
	source: 'builtin',
	category: CATEGORY,
};

// ---------------------------------------------------------------------------
// mem::search_nodes
// ---------------------------------------------------------------------------
export const searchNodesTool: ToolDefinition = {
	name: 'mem::search_nodes',
	description:
		'Search for nodes in the knowledge graph based on a query (case-insensitive substring match on name / entityType / observations).',
	inputSchema: {
		type: 'object',
		properties: {
			query: {
				type: 'string',
				description: 'The search query to match against entity names, types, and observation content',
			},
		},
		required: ['query'],
	},
	usage: '检索知识图谱记忆：对名称/类型/观察内容做大小写不敏感的子串匹配。',
	source: 'builtin',
	category: CATEGORY,
};

// ---------------------------------------------------------------------------
// mem::open_nodes
// ---------------------------------------------------------------------------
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
};

export const MEMORY_TOOL_DEFINITIONS: ToolDefinition[] = [
	createEntitiesTool,
	createRelationsTool,
	addObservationsTool,
	deleteEntitiesTool,
	deleteObservationsTool,
	deleteRelationsTool,
	readGraphTool,
	searchNodesTool,
	openNodesTool,
];

/**
 * 把 9 个 mem::* 工具注册到 registry，handler 委托给定 store。
 * 语义严格对齐 web-agent registerMemoryTools。
 */
export function registerMemoryTools(registry: IToolRegistry, store: KnowledgeGraphStoreLike): void {
	const wrap = (def: ToolDefinition, handler: ToolHandler) =>
		registry.register(
			{
				...def,
				source: 'builtin',
			},
			handler,
		);

	const exec = async <T>(name: string, fn: () => Promise<T>): Promise<CallToolResult> => {
		try {
			const data = await fn();
			return textResult(data);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return textResult({ error: msg }, true);
		}
	};

	wrap(createEntitiesTool, async (args) =>
		exec('mem::create_entities', async () => {
			const entities = Array.isArray((args as Record<string, unknown>).entities)
				? ((args as Record<string, unknown>).entities as Parameters<typeof store.createEntities>[0])
				: [];
			return store.createEntities(entities);
		}),
	);

	wrap(createRelationsTool, async (args) =>
		exec('mem::create_relations', async () => {
			const relations = Array.isArray((args as Record<string, unknown>).relations)
				? ((args as Record<string, unknown>).relations as Parameters<typeof store.createRelations>[0])
				: [];
			return store.createRelations(relations);
		}),
	);

	wrap(addObservationsTool, async (args) =>
		exec('mem::add_observations', async () => {
			const observations = Array.isArray((args as Record<string, unknown>).observations)
				? ((args as Record<string, unknown>).observations as Parameters<typeof store.addObservations>[0])
				: [];
			return store.addObservations(observations);
		}),
	);

	wrap(deleteEntitiesTool, async (args) =>
		exec('mem::delete_entities', async () => {
			const entityNames = Array.isArray((args as Record<string, unknown>).entityNames)
				? ((args as Record<string, unknown>).entityNames as unknown[]).map(String)
				: [];
			return store.deleteEntities(entityNames);
		}),
	);

	wrap(deleteObservationsTool, async (args) =>
		exec('mem::delete_observations', async () => {
			const deletions = Array.isArray((args as Record<string, unknown>).deletions)
				? ((args as Record<string, unknown>).deletions as Parameters<typeof store.deleteObservations>[0])
				: [];
			return store.deleteObservations(deletions);
		}),
	);

	wrap(deleteRelationsTool, async (args) =>
		exec('mem::delete_relations', async () => {
			const relations = Array.isArray((args as Record<string, unknown>).relations)
				? ((args as Record<string, unknown>).relations as Parameters<typeof store.deleteRelations>[0])
				: [];
			return store.deleteRelations(relations);
		}),
	);

	wrap(readGraphTool, async () => exec('mem::read_graph', () => store.readGraph()));

	wrap(searchNodesTool, async (args) =>
		exec('mem::search_nodes', async () => {
			const query = String((args as Record<string, unknown>).query ?? '').trim();
			if (!query) throw new Error('query is required');
			return store.searchNodes(query);
		}),
	);

	wrap(openNodesTool, async (args) =>
		exec('mem::open_nodes', async () => {
			const names = Array.isArray((args as Record<string, unknown>).names)
				? ((args as Record<string, unknown>).names as unknown[]).map(String)
				: [];
			if (names.length === 0) throw new Error('names is required');
			return store.openNodes(names);
		}),
	);
}

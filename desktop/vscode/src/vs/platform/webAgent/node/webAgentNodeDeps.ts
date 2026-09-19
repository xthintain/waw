/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// webAgent node 侧依赖聚合：在 common builtin 目录上追加 node 专属工具族（fs），
// 并提供缺省的注入式依赖实现（fetch-based HttpFetcher、纯内存 KnowledgeGraphStore）。
import type { IToolRegistry } from '../common/toolContract.js';
import {
	createWebAgentToolRegistry,
	type WebAgentToolDeps,
} from '../common/webAgentTools.js';
import {
	createReadFileHandler,
	createStatPathHandler,
	createWriteFileHandler,
	readFileTool,
	statPathTool,
	writeFileTool,
} from './fsWorkspaceTools.js';
import { fetchBasedHttpFetcher } from './httpClient.js';
import { KnowledgeGraphStore } from './knowledgeGraphStore.js';

export interface WebAgentNodeToolDeps extends WebAgentToolDeps {
	/** 是否注册 fs 工具族（本机读写）。默认 true。 */
	readonly registerFsTools?: boolean;
	/** mem 存储缺省实现参数（不提供则用纯内存 store）。 */
	readonly memoryFilePath?: string;
	readonly persistMemory?: boolean;
}

/**
 * 组装 node 侧完整 builtin 目录：
 *   - common：misc / web / session / mem（若提供 memoryStore）
 *   - node：  fs::read_file / fs::write_file / fs::stat_path（默认开启）
 * 缺省依赖接好：web::fetch 用 fetch-based fetcher；mem 用纯内存 KnowledgeGraphStore
 * （persist 可选，默认关闭纯内存以贴合「接口先行、不落盘污染」）。
 */
export function createWebAgentNodeToolRegistry(
	deps: WebAgentNodeToolDeps = {},
): { registry: IToolRegistry; memoryStore?: KnowledgeGraphStore } {
	const memoryStore = deps.memoryStore
		? undefined
		: new KnowledgeGraphStore({
			memoryFilePath: deps.memoryFilePath,
			...(deps.persistMemory !== undefined ? { persist: deps.persistMemory } : { persist: false }),
		});
	const registry = createWebAgentToolRegistry({
		...deps,
		fetcher: deps.fetcher ?? fetchBasedHttpFetcher,
		memoryStore: deps.memoryStore ?? memoryStore,
	});

	if (deps.registerFsTools !== false) {
		registry.register(readFileTool, createReadFileHandler());
		registry.register(writeFileTool, createWriteFileHandler());
		registry.register(statPathTool, createStatPathHandler());
	}

	return { registry, memoryStore: deps.memoryStore ? undefined : memoryStore };
}

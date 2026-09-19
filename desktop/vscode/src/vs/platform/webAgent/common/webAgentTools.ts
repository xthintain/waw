/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// webAgent 内置工具注册汇聚（builtin 目录）。
// 单一入口：创建一个 WebAgentToolRegistry 实例，把 web-agent 迁入的 S2 工具族全部
// 注册进去，得到完整 builtin 目录。供：
//   - IServerToolGroup 桥（webAgentServerTools）读取 definitions / 按名执行；
//   - 后续 bridge 侧转 OpenAI tools / 做 tool-approval。
// 无副作用：只组装注册，不启动任何 IO。注入式依赖集中在 WebAgentToolDeps，
// node 侧由 ../node/webAgentNodeDeps.ts 提供缺省实现。
import { type IToolRegistry, type KnowledgeGraphStoreLike } from './toolContract.js';
import {
	calculatorTool,
	createCalculatorHandler,
	createDatetimeHandler,
	createEchoHandler,
	datetimeTool,
	echoTool,
} from './miscTools.js';
import {
	createHttpFetchHandler,
	createWebSearchHandler,
	httpFetchTool,
	webSearchTool,
	type HttpFetcher,
} from './webTools.js';
import {
	createSearchConversationContextHandler,
	createSetSessionTitleHandler,
	searchConversationContextTool,
	setSessionTitleTool,
	type ConversationSearchService,
	type SessionTitleSink,
} from './sessionTools.js';
import { registerMemoryTools } from './memoryTools.js';
import { WebAgentToolRegistry } from './webAgentToolRegistry.js';

// ---------------------------------------------------------------------------
// 注入式依赖（缺省实现由调用方决定；node 侧见 ../node/webAgentNodeDeps.ts）
// ---------------------------------------------------------------------------

export interface WebAgentToolDeps {
	/** mem::* 的存储后端（缺省缺省 store 时 mem 族不注册，见 createWebAgentToolRegistry）。 */
	readonly memoryStore?: KnowledgeGraphStoreLike;
	/** web::fetch 的 HttpFetcher（缺省 = 返回未接线错误）。 */
	readonly fetcher?: HttpFetcher;
	/** session::set_title 的改名 sink（缺省 = 返回未接线错误）。 */
	readonly sessionTitleSink?: SessionTitleSink;
	/** session::search_context 的检索服务（缺省 = 返回未接线结果）。 */
	readonly conversationSearch?: ConversationSearchService;
	/** web::search 的 fetch 实现与 searxng 基址（可选，穿透给 createWebSearchHandler）。 */
	readonly searchFetch?: typeof fetch;
	readonly searchBaseUrl?: string;
}

const NOT_WIRED_FETCHER: HttpFetcher = {
	async get() {
		return { status: 0, body: 'not wired: inject a HttpFetcher into WebAgentToolDeps' };
	},
};

function orWire<T>(value: T | undefined, fallback: T): T {
	return value ?? fallback;
}

/**
 * 组装并返回完整 builtin 目录（misc / web / session / mem）。
 * fs 族（fs::read_file / write_file / stat_path）依赖 node fs 与本地根解析，
 * 由 node 侧 ../node/webAgentNodeDeps.ts 的 createWebAgentNodeToolRegistry 追加。
 */
export function createWebAgentToolRegistry(deps: WebAgentToolDeps = {}): IToolRegistry {
	const registry = new WebAgentToolRegistry();

	// misc 族（零外部依赖）
	registry.register(echoTool, createEchoHandler());
	registry.register(calculatorTool, createCalculatorHandler());
	registry.register(datetimeTool, createDatetimeHandler());

	// web 族
	registry.register(webSearchTool, createWebSearchHandler(deps.searchFetch, deps.searchBaseUrl));
	registry.register(
		httpFetchTool,
		createHttpFetchHandler(orWire(deps.fetcher, NOT_WIRED_FETCHER)),
	);

	// session 族
	registry.register(
		setSessionTitleTool,
		createSetSessionTitleHandler(
			orWire(deps.sessionTitleSink, { rename: async () => 'not wired: session title sink not configured' }),
		),
	);
	registry.register(
		searchConversationContextTool,
		createSearchConversationContextHandler(
			orWire(deps.conversationSearch, { search: async () => ({ hits: [], notice: 'not wired: conversation search not configured' }) }),
		),
	);

	// mem 族（store 缺省未提供时不注册，由调用方决定是否提供持久化 store）
	if (deps.memoryStore) {
		registerMemoryTools(registry, deps.memoryStore);
	}

	return registry;
}

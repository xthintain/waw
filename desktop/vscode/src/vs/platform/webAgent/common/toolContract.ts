/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';

// webAgent platform: 工具契约（Tool Contract）——**唯一权威**。
// 迁移自 web-agent 仓库的 `packages/shared-types/src/index.ts`（L788-821）与
// `services/agent-service/src/business/tools/tool-registry.ts`（L27-150）。
// 只迁**契约 / 骨架**：字段名、类型与语义与源一一对应，剥除 Nest 装饰器，落成 vscode 分层风格。
// 本文件位于 `common/` 层，仅依赖 `src/vs/base/common/*` 与 `src/vs/platform/*`，无 node 依赖。
//
// 契约收敛说明（S2 → S1）：`common/contract.ts`（S2 自包含副本）已并入本文件后删除。
// 本文件除了工具契约核心类型，还汇聚了 S2 工具族引用但 S1 原版未覆盖的部分——结果
// 封装助手 `textResult`、内存知识图谱类型（`KnowledgeGraph` 等）。自本文件起，webAgent
// 域只剩这一份权威契约，工具实现统一以相对路径从本文件导入。

// ---------------------------------------------------------------------------
// 工具定义（ToolDefinition）—— web-agent shared-types L788-804（一字不改，语义一致）
// ---------------------------------------------------------------------------

export interface ToolDefinition {
	name: string;
	description?: string;
	inputSchema: {
		type: 'object';
		properties?: Record<string, unknown>;
		required?: string[];
	};
	source?: 'builtin' | 'mcp' | 'skill' | 'plugin';
	/** 所属 Hub 条目 id */
	pluginId?: string;
	pluginName?: string;
	/** 内置工具族系（workflow/fs/shell/sandbox/plugin/tool/web/session/workspace/cmd/misc）；非内置工具缺省 */
	category?: string;
	/** 内置工具使用规范（自动注入 system prompt 帮助段）；未填则不生成独立帮助条目 */
	usage?: string;
}

// ---------------------------------------------------------------------------
// MCP 标准的工具调用结果（CallToolResult）—— web-agent shared-types L818-821
// ---------------------------------------------------------------------------

export interface CallToolResult {
	content: Array<{ type: 'text'; text: string } | { type: 'json'; json: unknown }>;
	isError?: boolean;
}

// ---------------------------------------------------------------------------
// 工具执行上下文（ToolContext）—— web-agent tool-registry.ts L27-57（全字段迁入）
// ---------------------------------------------------------------------------

/**
 * RunToolSurface 最小接口。web-agent 用它避免 tool-registry ↔ run-tool-surface
 * 的静态循环依赖；此处仅声明契约所需的工具广告 / 禁用查询面。
 */
export interface IRunToolSurface {
	advertise(names: string[]): string[];
	isAdvertised(name: string): boolean;
	isDisabled(name: string): boolean;
	disable(name: string): void;
	enable(names: string[]): string[];
	enableAll(): string[];
	statusSnapshot(): { disabled: string[]; advertised: string[]; builtins: string[] };
	detailFor(name: string): ToolDefinition | null;
	toOpenAiTools(): OpenAiTool[];
	searchBriefs(q: string, limit?: number): Array<{ name: string; description?: string }>;
	toolsForAgent?(): ToolDefinition[];
}

/**
 * 工具执行上下文：跨边界 requestId + 中断信号，透传到工具实现。
 */
export interface ToolContext {
	requestId: string;
	signal: AbortSignal;
	/** 用户已通过 HITL 批准本条 shell 命令时跳过黑名单（仅 shell_exec 使用） */
	bypassShellBlacklist?: boolean;
	/** 用户已通过 HITL 批准切换工作区（set_primary / move_session / set_global） */
	workspaceSwitchApproved?: boolean;
	/** 用户已通过 HITL 批准 Plan 工具（plan_create / plan_update_todo） */
	planApproved?: boolean;
	/** 工作流 Run 沙箱根目录：覆盖 workspaceRoot */
	sandboxRoot?: string;
	/** cgroup v2 路径，子进程 PID 写入 cgroup.procs（可写时） */
	cgroupPath?: string;
	/** systemd --user 瞬时 slice：shell 经 systemd-run 进入 */
	systemdSlice?: string;
	/** 当前用户（工作流存模板 / 提交 Run 需要） */
	userId?: string;
	sessionId?: string;
	/** 本轮工具广告面（load_tools 写入；内置工具始终可见）。结构兼容 IRunToolSurface */
	toolSurface?: IRunToolSurface;
	/** 会话绑定的 SSH 远程目标 */
	remoteTargetId?: string;
	remoteWorkspaceRoot?: string;
	/** 多工作区：默认可写根列表；缺省则仅 sandboxRoot / 全局根 */
	writableRoots?: string[];
	/** 当前 shell 代理设置（shell::set_proxy 写入）；shell::exec 等据此注入 HTTP(S)_PROXY */
	shellProxy?: { url?: string; noProxy?: string };
}

// ---------------------------------------------------------------------------
// 工具执行函数（ToolHandler）—— web-agent tool-registry.ts L59-63
// 源定义参数为 `Record<string, unknown>`（工具实现收到已解析 args）。
// ---------------------------------------------------------------------------

export type ToolHandler = (
	args: Record<string, unknown>,
	ctx: ToolContext,
) => Promise<CallToolResult>;

export interface RegisteredTool {
	definition: ToolDefinition;
	handler: ToolHandler;
}

/** OpenAI tool_use 协议的 tools 数组项（function.parameters 即 inputSchema）。 */
export interface OpenAiTool {
	type: 'function';
	function: {
		name: string;
		description?: string;
		/** 由 llm-compat wire 层统一补 true；此处可选预声明 */
		strict?: boolean;
		parameters: ToolDefinition['inputSchema'];
	};
}

// ---------------------------------------------------------------------------
// 结果封装（自 S2 common/contract.ts 并入；多族 tool handler 共用）
// ---------------------------------------------------------------------------

/** 把任意数据包装成单 text content 的 CallToolResult；错误置 isError。 */
export function textResult(data: unknown, isError = false): CallToolResult {
	return {
		content: [
			{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) },
		],
		...(isError ? { isError: true } : {}),
	};
}

// ---------------------------------------------------------------------------
// 内存知识图谱类型（自 S2 common/contract.ts 并入；对齐 @waw/shared-types）
// ---------------------------------------------------------------------------

export interface KnowledgeEntity {
	name: string;
	entityType: string;
	observations: string[];
}

export interface KnowledgeRelation {
	from: string;
	to: string;
	relationType: string;
}

export interface KnowledgeGraph {
	entities: KnowledgeEntity[];
	relations: KnowledgeRelation[];
}

export interface AddObservationsResult {
	entityName: string;
	addedObservations: string[];
}

/** 知识图谱存储的最小读写面，供 mem::* 工具 handler 委托（node 实现见 knowledgeGraphStore）。 */
export interface KnowledgeGraphStoreLike {
	readGraph(): Promise<KnowledgeGraph>;
	createEntities(entities: KnowledgeEntity[]): Promise<KnowledgeEntity[]>;
	createRelations(relations: KnowledgeRelation[]): Promise<KnowledgeRelation[]>;
	addObservations(
		observations: Array<{ entityName: string; contents: string[] }>,
	): Promise<AddObservationsResult[]>;
	deleteEntities(entityNames: string[]): Promise<void>;
	deleteObservations(
		deletions: Array<{ entityName: string; observations: string[] }>,
	): Promise<void>;
	deleteRelations(relations: KnowledgeRelation[]): Promise<void>;
	searchNodes(query: string): Promise<KnowledgeGraph>;
	openNodes(names: string[]): Promise<KnowledgeGraph>;
}

// ---------------------------------------------------------------------------
// 工具注册中心（IToolRegistry）—— 骨架接口
// 对应 web-agent tool-registry.ts L82-150 的 register / list / toOpenAiTools 语义。
// 注意：web-agent 的 ToolRegistry 是 Nest `@Injectable` class（运行时 class token，
// 必须 value export）；vscode 侧换成纯接口 + createDecorator 服务 token。
// **本阶段只做接口，完整实现由后续阶段落盘。**
// ---------------------------------------------------------------------------

export const IToolRegistry = createDecorator<IToolRegistry>('webAgentToolRegistry');

/**
 * 工具注册中心（服务侧）。单一职责：注册与查找工具，不含执行逻辑。
 * 工具定义遵循 MCP 标准（name + description + JSON Schema inputSchema）；
 * LLM 调用侧转 OpenAI tool_use 协议（function.parameters = inputSchema）。
 * 实现方负责在 dispose 时显式清理（沿用 vscode Disposable 惯例）。
 */
export interface IToolRegistry {
	readonly _serviceBrand: undefined;

	/** 注册一个工具；同名重复注册抛错（语义对齐 web-agent register）。 */
	register(definition: ToolDefinition, handler: ToolHandler): void;

	/** 注册内置（`source: 'builtin'`）工具。 */
	registerBuiltin(definition: ToolDefinition, handler: ToolHandler): void;

	/** 按名称注销，返回是否移除成功。 */
	unregister(name: string): boolean;

	/** 注销某插件 id 下的全部工具，返回被移除的工具名。 */
	unregisterByPluginId(pluginId: string): string[];

	/** 列出某插件 id 下的工具定义。 */
	listByPluginId(pluginId: string): ToolDefinition[];

	/** 取单个已注册工具（定义 + 处理器）。 */
	get(name: string): RegisteredTool | undefined;

	/** 列出全部工具定义。 */
	list(): ToolDefinition[];

	/** 转为 OpenAI tool_use 协议的 tools 数组，供 LLM Provider 使用。 */
	toOpenAiTools(opts?: { onlyBuiltin?: boolean }): OpenAiTool[];
}

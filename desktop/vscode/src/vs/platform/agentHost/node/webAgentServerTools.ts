/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// webAgent 工具 → vscode agent host `IServerToolGroup` 桥。
// 把 `WebAgentToolRegistry` 的 builtin 目录暴露成 agent host 的 server tools：
//   - `definitions` 从 registry 目录转换（name / description / inputSchema）；
//   - `execute` 查 registry → 调对应 ToolHandler（传真实 ToolContext，含 requestId/signal，
//     满足 S1 契约 requestId: string / signal: AbortSignal 的必填约束）→ 取 text 结果返回；
//   - `canRequireConfirmation` / `requiresConfirmation`：对需审批的工具（fs 写 / session 改名 /
//     plan 类，web-agent 语义）返回 true。
//
// 名称策略：保留 web-agent 原名（如 `misc::echo`）作为 vscode 平铺名，不去 `::`——web-agent
// 的 `misc`/`web`/`session`/`mem`/`fs` 族前缀本身就是 category，语义清晰且不会与既有
// server tools 冲突（AgentServerToolHost 构造时对重名抛错）。映射关系由 registry 主导，
// 无需额外改名表。
import type { IAgentServerToolDefinition } from '../common/agentServerTools.js';
import type { AgentHostStateManager } from './agentHostStateManager.js';
import type {
	IServerToolDisplay,
	IServerToolDisplayResult,
	IServerToolExecutionContext,
	IServerToolGroup,
} from './shared/agentServerToolHost.js';
import type { IToolRegistry, ToolContext } from '../../webAgent/common/toolContract.js';

/**
 * web-agent 侧需要交互确认的工具名。当前迁入族里：
 *   - fs::write_file：改写工作区文件，值得先问一句（side-effect）
 *   - session::set_title：改会话标题
 *   - 预留：misc::ask_human / cmd::plan 族（待适配，不在本次目录内）
 */
const WEBAGENT_CONFIRM_TOOLS = new Set([
	'fs::write_file',
	'fs::delete_file',
	'session::set_title',
	'misc::ask_human',
]);

/**
 * 把 web-agent 的 ToolContext 从 IServerToolExecutionContext 转出来。
 * - requestId 用 turnId ?? chatUri 兜底；
 * - signal 独立 AbortController（当前无 session 级调查面——execute 层中断是接不通的，
 *   真实中断仍走子进程侧 run 的 AbortController）；
 * - writableRoots 取 session 的 workingDirectories[0]（面板打开的会话工作区），
 *   让 fs 工具（read/write/stat）真正能以「当前工作区」为根执行，
 *   否则连 `webAgent` 自己的 fs 工具也会因「path outside writable roots」报错。
 */
function toWebAgentToolContext(stateManager: AgentHostStateManager, context: IServerToolExecutionContext): ToolContext {
	const session = stateManager.getSessionState(context.chatUri);
	const workingDirectory = session?.workingDirectories?.[0];
	return {
		requestId: context.turnId ?? context.chatUri.toString(),
		signal: new AbortController().signal,
		writableRoots: workingDirectory ? [workingDirectory] : undefined,
	};
}

/**
 * 构造 webAgent 的 IServerToolGroup。registry 为必填：提供 builtin 目录（定义）与
 * 按名执行（handler）。后续「连 web-agent 后端」时只需替换 execute 的分发实现，
 * definitions / 确认面不变。
 */
export function createWebAgentServerToolGroup(registry: IToolRegistry): IServerToolGroup {
	const definitions: IAgentServerToolDefinition[] = registry
		.list()
		.map((def) => ({
			name: def.name,
			description: def.description,
			inputSchema: {
				type: 'object' as const,
				...(def.inputSchema.properties ? { properties: def.inputSchema.properties as Record<string, object> } : {}),
				...(def.inputSchema.required ? { required: def.inputSchema.required } : {}),
			},
		}));

	const group: IServerToolGroup = {
		definitions,

		isEnabled(toolName: string): boolean {
			return registry.get(toolName) !== undefined;
		},

		canRequireConfirmation(toolName: string): boolean {
			return WEBAGENT_CONFIRM_TOOLS.has(toolName);
		},

		requiresConfirmation(_stateManager, _context, toolName: string): boolean {
			return WEBAGENT_CONFIRM_TOOLS.has(toolName);
		},

		async execute(_stateManager: AgentHostStateManager, context, toolName, rawArgs): Promise<string> {
			const registered = registry.get(toolName);
			if (!registered) {
				throw new Error(`Unknown webAgent tool: ${toolName}`);
			}
			const args = (rawArgs ?? {}) as Record<string, unknown>;
			const result = await registered.handler(args, toWebAgentToolContext(_stateManager, context));
			// 取 text 内容拼回字符串（web-agent CallToolResult）。
			const text = result.content
				.filter((part): part is { type: 'text'; text: string } => part.type === 'text')
				.map((part) => part.text)
				.join('\n');
			if (result.isError) {
				throw new Error(text || `webAgent tool failed: ${toolName}`);
			}
			return text || '(no output)';
		},

		getDisplay(toolName: string, _args: unknown, result?: IServerToolDisplayResult): IServerToolDisplay | undefined {
			const name = toolName.split('::').pop() ?? toolName;
			return {
				displayName: name,
				invocationMessage: `Using Web Agent tool ${name}`,
				...(result ? { pastTenseMessage: `Used Web Agent tool ${name}` } : {}),
			};
		},
	};

	return group;
}

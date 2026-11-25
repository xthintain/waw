/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// webAgent（IAgent）存根：让 `webagent` 能作为 vscode agent host 的 provider 注册并
// 出现在 Chat 面板的 Agent 模式/模型选择器里。目标是「面板可见」，不跑真实逻辑。
// 最简先例：src/vs/platform/agentHost/test/node/mockAgent.ts 的 MockAgent。
//
// 当前实现：
//   - id = 'webagent'，getDescriptor 返回可辨识的名称与描述；
//   - models 暴露一个占位模型，使模型选择器可用；
//   - chats 最小实现（createChat 成功返回、getMessages 空、sendMessage 仅记录），
//     让面板建立会话不崩；
//   - 其余 IAgent 方法返回空占位 / no-op。后续 `webagent service 适配`在这些最小
//     方法上接入真实后端。
import { Emitter, Event } from '../../../base/common/event.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import { observableValue } from '../../../base/common/observable.js';
import { dirname, join, resolve } from '../../../base/common/path.js';
import { existsSync } from 'fs';
import { URI } from '../../../base/common/uri.js';
import {
	type AgentChatMigrationResult,
	type AgentChatOperationContext,
	type AgentProvider,
	type AgentSignal,
	type IActiveClient,
	type IAgent,
	type IAgentActionSignal,
	type IAgentChatConfigCompletionsParams,
	type IAgentChatContext,
	type IAgentChatMetadata,
	type IAgentChatMetadataOptions,
	type IAgentChats,
	type IAgentCreateChatOptions,
	type IAgentCreateChatResult,
	type IAgentDescriptor,
	type IAgentDiscoveredChat,
	type IAgentMaterializeChatEvent,
	type IAgentModelInfo,
	type IAgentResolveChatConfigParams,
	type IAgentToolPendingConfirmationSignal,
	type IAgentTurnDiagnosticSnapshot,
} from '../common/agent.js';
import {
	type MessageAttachment,
	type ModelSelection,
	type ProtectedResourceMetadata,
} from '../common/state/protocol/state.js';
import {
	type ChatInputAnswer,
	type ChatInputResponseKind,
	type Customization,
	createErrorResponsePart,
	MessageKind,
	ResponsePartKind,
	ToolCallStatus,
	ToolResultContentType,
	TurnState,
	type ErrorInfo,
	type ToolCallResult,
	type Turn,
} from '../common/state/sessionState.js';
import type {
	ResolveSessionConfigResult,
	SessionConfigCompletionsResult,
} from '../common/state/protocol/commands.js';
import { ActionType, type ChatAction } from '../common/state/sessionActions.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { ILogService } from '../../log/common/log.js';
import { IAgentHostAuthenticationService } from './agentHostAuthenticationService.js';
import { IAgentHostGitHubEndpointService } from './agentHostGitHubEndpointService.js';
import { AgentHostIdleShutdownEnvVar } from '../common/agentService.js';
import { ICopilotApiService } from './shared/copilotApiService.js';
import { WebAgentProcess, type WebAgentChildEvent, type WebAgentToolInfo } from '../../webAgent/node/webAgentProcess.js';
import {
	buildWebAgentChildEnv,
	loadWebAgentConfig,
	setWebAgentDefaultModel,
	webAgentConfigPath,
} from '../../webAgent/node/webAgentConfig.js';
import {
	appendWebAgentHistory,
	clearWebAgentHistory,
	loadWebAgentHistory,
	webAgentHistoryFile,
} from '../../webAgent/node/webAgentHistory.js';
import {
	clearWebAgentWorktree,
	loadWebAgentWorktree,
	webAgentWorktreeFile,
	writeWebAgentWorktree,
} from '../../webAgent/node/webAgentWorktreeStore.js';

export const WEBAGENT_PROVIDER_ID: AgentProvider = 'webagent';
export const WEBAGENT_MODEL_ID = 'webagent-default';
export const WEBAGENT_MODEL_NAME = 'Web Agent (stub)';

/** 无任何生效模型时的占位模型（下拉非空、与旧面板兼容）。 */
const WEBAGENT_FALLBACK_MODEL: IAgentModelInfo = {
	provider: WEBAGENT_PROVIDER_ID,
	id: WEBAGENT_MODEL_ID,
	name: WEBAGENT_MODEL_NAME,
	maxContextWindow: 128_000,
	supportsVision: false,
};

/** 仓库根标记：pnpm workspace + agent-service 包。 */
function isRepoRoot(dir: string): boolean {
	return (
		existsSync(join(dir, 'pnpm-workspace.yaml')) &&
		existsSync(join(dir, 'services', 'agent-service', 'package.json'))
	);
}

/**
 * 从 cwd 向上找仓库根。`scripts/code.bat` 与 `.vscode/launch.json` 都不注入
 * `WAW_REPO_ROOT`，此时 cwd 是 `desktop/vscode`，直接回退 cwd 会拼出不存在的
 * `desktop/vscode/services/...`。
 */
function findRepoRoot(start: string): string | undefined {
	let dir = resolve(start);
	for (;;) {
		if (isRepoRoot(dir)) {
			return dir;
		}
		const parent = dirname(dir);
		if (parent === dir) {
			return undefined;
		}
		dir = parent;
	}
}

/**
 * web-agent service 仓库根目录（子进程 cwd 与 stdout-server 编译产物定位）。
 * `WAW_REPO_ROOT` 可能带引号（setx 的常见写法）或来自 Git-Bash（`/d/work/waw`），
 * 一律归一成当前平台的绝对路径；缺失或空值先向上找仓库根，再回退 cwd
 * （stdin-server 只读 tools + 内置 StubLlm，不依赖 DB / 配置，故 cwd 唯一影响
 * 是内置工具，如 shell::exec 默认目录）。
 */
function resolveServiceRoot(raw: string | undefined): string {
	const value = raw
		?.trim()
		.replace(/^"(.*)"$/s, '$1')
		.replace(/^'(.*)'$/s, '$1');
	if (value) {
		if (process.platform === 'win32' && /^\/[A-Za-z](\/|$)/.test(value)) {
			return resolve(`${value[1].toUpperCase()}:\\`, value.slice(2));
		}
		return resolve(value);
	}
	return findRepoRoot(process.cwd()) ?? process.cwd();
}

const WEBAGENT_SERVICE_ROOT = resolveServiceRoot(process.env.WAW_REPO_ROOT);
const WEBAGENT_STDIN_SERVER_JS = 'services/agent-service/dist/cli/stdin-server.js';

/**
 * web-agent 子进程空闲回收时长（毫秒）。宿主进程（electron-main）把 renderer 的
 * `chat.agentHost.idleShutdownMinutes` 经 {@link AgentHostIdleShutdownEnvVar} 注入
 * 该进程环境；0 或负数禁用自动回收，缺省按默认 5 分钟。
 */
function webAgentIdleTimeoutMs(): number {
	const minutes = Number(process.env[AgentHostIdleShutdownEnvVar] ?? 5);
	return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 0;
}

/**
 * CallToolResult → vscode ToolCallResult。子进程工具输出的 text 内容块原样映射；
 * isError 决定 success。json 内容块当前不展示（面板渲染 text 为主）。
 */
function toToolCallResult(result: unknown): ToolCallResult {
	const r = result as
		{ content?: Array<{ type?: string; text?: string }>; isError?: boolean } | undefined;
	const content = (r?.content ?? [])
		.filter((c) => c.text !== undefined)
		.map((c) => ({ type: ToolResultContentType.Text as const, text: c.text ?? '' }));
	return {
		success: r?.isError !== true,
		pastTenseMessage: r?.isError ? '工具执行失败' : '工具执行完成',
		...(content.length > 0 ? { content } : {}),
	};
}

export class WebAgent implements IAgent {
	private readonly _discoveredChatsEmitter = new Emitter<readonly IAgentDiscoveredChat[]>();
	readonly onDidDiscoverChats = this._discoveredChatsEmitter.event;
	private readonly _onDidChatProgress = new Emitter<AgentSignal>();
	readonly onDidChatProgress = this._onDidChatProgress.event;
	private readonly _onDidMaterializeChatEmitter = new Emitter<IAgentMaterializeChatEvent>();
	readonly onDidMaterializeChat = this._onDidMaterializeChatEmitter.event;
	readonly onDidChangeChatData = Event.None;
	readonly onDidSpawnChat = Event.None;
	private readonly _models = observableValue<readonly IAgentModelInfo[]>(this, []);
	readonly models = this._models;

	/** provider id（构造无需外部传，注册方按 WEBAGENT_PROVIDER_ID 识别）。 */
	readonly id: AgentProvider = WEBAGENT_PROVIDER_ID;

	/** 已被 chats.createChat 建立 / sendMessage 触达的 chat URIs。 */
	private readonly _chats = new Map<string, URI>();

	/** 每 chat 的已选模型（ModelSelection{ id }），changeModel 写入，getModel 读出（telemetry/展示）。 */
	private readonly _chatModels = new Map<string, ModelSelection>();

	/** 最近的 chat（getModel 无参数时的回退），供 telemetry 取当前模型。 */
	private _lastChatKey: string | undefined;

	/**
	 * 已 fire 过 onDidMaterializeChat 的 chat（首次发送时一次）：host 据此把 provisional
	 * 会话落库（markSessionPersisted）+ 按 worktree 刷新 git 状态。重复 fire 会让 host
	 * 重复持久化，故只发一次；后续发送仅透传工作区根。
	 */
	private readonly _materializedChats = new Set<string>();

	/** 每 chat 的会话工作区根（worktree URI，host 首轮发送时解析传入）。getChatMetadata 据此报 workingDirectories。 */
	private readonly _chatWorktrees = new Map<string, URI>();

	/** 每 chat 的稳定创建/修改时间（getChatMetadata 用；避免每次调用 Date.now() 造成时间戳漂移）。 */
	private readonly _chatCreatedAt = new Map<string, number>();
	private readonly _chatModifiedAt = new Map<string, number>();

	/**
	 * 每会话的 LLM 消息历史（LlmMessage[] 形状的子集：user/assistant 文本）。
	 * 让多轮 sendMessage 真正做到「续聊」——子进程 run 里透传给 AgentRunner，
	 * StubLlm 以最后 user 文本作答、真实 LLM 则带到完整上下文。
	 * 当前只存文本轮；tool_call/tool_result 轮次可在后续升级中一并累计。
	 */
	private readonly _sessionHistory = new Map<
		string,
		Array<{ role: 'user' | 'assistant'; content: string }>
	>();

	/**
	 * 惰性 spawn 的 web-agent 子进程桥（每个 WebAgent 实例一个）。
	 * WAW_LLM_* env 在首次 spawn 时（首个 run）从配置文件（userDataPath 派生）冻结注入——
	 * 改配置后需新开对话（新 WebAgent 实例）才生效。
	 */
	private readonly _process: WebAgentProcess;

	/** 子进程 stderr → vscode 日志的订阅，随 WebAgent 生命周期释放。 */
	private _stderrSub: IDisposable | undefined;

	/** 惰性拉取并缓存的内置工具目录 promise（见 {@link getToolCatalog}）。undefined 表示未拉取。 */
	private _toolCatalog: Promise<readonly WebAgentToolInfo[]> | undefined;

	constructor(
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService,
		@ILogService private readonly logService: ILogService,
		@IAgentHostAuthenticationService private readonly authService: IAgentHostAuthenticationService,
		@IAgentHostGitHubEndpointService private readonly gitHubEndpointService: IAgentHostGitHubEndpointService,
		@ICopilotApiService private readonly copilotApiService: ICopilotApiService,
	) {
		// 脚本路径必须绝对：process.execPath 是 electron（dev/桌面）时，相对路径会被
		// electron 按自身可执行目录解析成 `.build\electron\services\...`，导致「找不到 app」。
		const stdinServerJs = join(WEBAGENT_SERVICE_ROOT, WEBAGENT_STDIN_SERVER_JS);
		this._process = new WebAgentProcess({
			command: process.execPath,
			args: [stdinServerJs],
			cwd: WEBAGENT_SERVICE_ROOT,
			// LLM env 从 `{userDataPath}/webagent/config.json` 折算（唯一来源）；
			// ELECTRON_RUN_AS_NODE=1 让 electron 以 Node 运行时跑 stdin-server CLI，
			// 否则 electron 会把它当 Electron app 启动。node 进程忽略该变量，恒设无害。
			env: buildWebAgentChildEnv(environmentService, { ELECTRON_RUN_AS_NODE: '1' }),
			// 与 renderer 侧 host 空闲回收同设置（`chat.agentHost.idleShutdownMinutes`），
			// 由 electron-main 经 env 注入；子进程不再随 host 常驻时可单独回收。
			idleTimeoutMs: webAgentIdleTimeoutMs(),
		});
		this._models.set(this._loadModelInfos(), undefined);

		// 统一日志：web-agent 子进程 stderr（pino JSON）逐行汇入 vscode ILogService，
		// 与 agent host 其余日志同源（日志文件 + 输出面板），带 [webAgent] 前缀。
		this._stderrSub = this._process.onDidStderrLine((line) => this._routeChildLog(line));
	}

	/**
	 * 从 `{userDataPath}/webagent/config.json` 读 enabled models → IAgentModelInfo[]。
	 * 面板模型下拉据此渲染（经 AgentSideEffects → RootAgentsChanged → AgentHostLanguageModelProvider）。
	 * 没启用任何模型时回退单个占位 stub，避免下拉空 + 保持与旧面板兼容。
	 */
	private _loadModelInfos(): IAgentModelInfo[] {
		const config = loadWebAgentConfig(webAgentConfigPath(this.environmentService));
		const models = config.models
			.filter((m) => m.isEnabled !== false)
			.map((m): IAgentModelInfo => ({
				provider: this.id,
				id: m.id,
				name: m.label,
				maxContextWindow: m.contextTokens ?? 128_000,
				supportsVision: false,
			}));
		return models.length > 0
			? models
			: [WEBAGENT_FALLBACK_MODEL];
	}

	/** config 的 defaultModel 对应 ModelSelection（新会话/无显式选择时的兜底）。 */
	private _defaultModelSelection(): ModelSelection | undefined {
		const config = loadWebAgentConfig(webAgentConfigPath(this.environmentService));
		const model = config.models.find((m) => m.id === config.defaultModelId) ?? config.models[0];
		return model ? { id: model.id } : undefined;
	}

	/**
	 * 用户隔离标识（userId）：解析 GitHub 登录账号 login 作稳定键。
	 *
	 * 子进程 InMemorySessionStore 按 userId+sessionId 隔离会话，不同 GitHub 用户 → 不同
	 * userId → 彼此不可见。登录账号经 copilot 资源 token 的 `/user` 缓存解析（与
	 * CopilotAgent.getNetworkDiagnosticsAccount 同源），成本低、无需额外网络往返。
	 *
	 * 未登录 / 解析失败时回退固定 'local'（单用户内嵌场景），保证 userId 始终有值，
	 * 子进程不会因缺 userId 用 randomUUID 造出每 run 都变的隔离键。
	 */
	private async _resolveUserId(): Promise<string> {
		try {
			const resource = this.gitHubEndpointService.getCopilotResource();
			const token = this.authService.getAuthToken({
				resource: resource.resource,
				scopes: resource.scopes_supported,
			});
			if (token) {
				const login = await this.copilotApiService.resolveUserLogin?.(token);
				if (login) {
					return login;
				}
			}
		} catch (err) {
			this.logService.warn(`[webAgent] 解析 GitHub 账号失败，回退 local：${err instanceof Error ? err.message : String(err)}`);
		}
		return 'local';
	}

	/**
	 * 网络诊断账号：返回已解析的 GitHub login；未登录 / 解析失败回退 'local' 时不返回
	 * （避免网络诊断面板把占位符当真实账号显示）。
	 */
	async getNetworkDiagnosticsAccount(): Promise<string | undefined> {
		const userId = await this._resolveUserId();
		return userId === 'local' ? undefined : userId;
	}

	/**
	 * 可选 IAgent.refreshModels：重读 config 刷新模型目录。构造时未在 queueMicrotask 里
	 * 主动触发（node fs 读完即定）；由共享 AgentModelRefreshScheduler（30min, turn-gated）
	 * 兜底周期调用；config 变化加新模型后新开对话即见。
	 */
	async refreshModels(): Promise<void> {
		this._models.set(this._loadModelInfos(), undefined);
	}

	/**
	 * 返回子进程注册的内置工具目录（name/description/category），供 AgentSideEffects
	 * 经 AgentInfo.tools 注入 rootState、再由 Plugins 面板渲染成「内置工具」包。
	 * 惰性拉取并缓存（并发调用共享同一 in-flight promise）；失败时回退空数组。
	 */
	async getToolCatalog(): Promise<readonly WebAgentToolInfo[]> {
		if (this._toolCatalog === undefined) {
			this._toolCatalog = this._process.listTools().catch(() => []);
		}
		return this._toolCatalog;
	}

	/** 解析 web-agent 子进程的 pino JSON 行，按 level 转入 vscode 日志。非 JSON 当 info 兜底。 */
	private _routeChildLog(line: string): void {
		const PREFIX = '[webAgent]';
		if (!line.startsWith('{')) {
			this.logService.info(`${PREFIX} ${line}`);
			return;
		}
		let parsed: { level?: number; msg?: string } | undefined;
		try {
			parsed = JSON.parse(line) as { level?: number; msg?: string };
		} catch {
			this.logService.info(`${PREFIX} ${line}`);
			return;
		}
		// pino level：10 trace / 20 debug / 30 info / 40 warn / 50 error / 60 fatal
		const level = parsed.level ?? 30;
		const msg = parsed.msg ?? line;
		if (level <= 10) {
			this.logService.trace(`${PREFIX} ${msg}`);
		} else if (level <= 20) {
			this.logService.debug(`${PREFIX} ${msg}`);
		} else if (level >= 50) {
			this.logService.error(`${PREFIX} ${msg}`);
		} else if (level >= 40) {
			this.logService.warn(`${PREFIX} ${msg}`);
		} else {
			this.logService.info(`${PREFIX} ${msg}`);
		}
	}

	/** 清空单 chat 的全部内存态（chats/disposeChat/releaseChat 共用，避免逐字段遗漏）。 */
	private _destroyChatState(chatKey: string): void {
		this._chats.delete(chatKey);
		this._chatModels.delete(chatKey);
		this._sessionHistory.delete(chatKey);
		this._materializedChats.delete(chatKey);
		this._chatWorktrees.delete(chatKey);
		this._chatCreatedAt.delete(chatKey);
		this._chatModifiedAt.delete(chatKey);
		if (this._lastChatKey === chatKey) {
			this._lastChatKey = undefined;
		}
	}

	getDescriptor(): IAgentDescriptor {
		return {
			provider: this.id,
			displayName: 'Web Agent',
			description: 'web-agent 迁移占位 agent（接口先行，尚未接真实后端）',
			capabilities: { multipleChats: { fork: true } },
		};
	}

	readonly chats: IAgentChats = {
		createChat: async (
			chat: URI,
			_context: AgentChatOperationContext,
			_options?: IAgentCreateChatOptions,
		): Promise<IAgentCreateChatResult | void> => {
			const chatKey = chat.toString();
			this._chats.set(chatKey, chat);
			if (!this._chatCreatedAt.has(chatKey)) {
				this._chatCreatedAt.set(chatKey, Date.now());
				this._chatModifiedAt.set(chatKey, Date.now());
			}
			// 新会话模型：createChat 携带的 model（面板选中的）优先，其次 config 的 defaultModel。
			const selected = _options?.model ?? this._defaultModelSelection();
			if (selected) {
				this._chatModels.set(chatKey, selected);
			}
			// provisional：webagent 在此只分配内存占位（worktree/落盘都在 host 侧首轮发送时
			// resolveWorkingDirectoryBeforeSend 完成）。host 据此推迟 sessionAdded 通知，
			// 并保留 pending 标记——首次 sendMessage 时我们再 fire onDidMaterializeChat。
			return { provisional: true };
		},
		disposeChat: async (chat: URI): Promise<void> => {
			this._destroyChatState(chat.toString());
			// 会话销毁时清空磁盘历史/worktree 索引，避免旧上下文残留污染新会话。
			clearWebAgentHistory(webAgentHistoryFile(this.environmentService, chat.toString()));
			clearWebAgentWorktree(webAgentWorktreeFile(this.environmentService, chat.toString()));
		},
		releaseChat: async (chat: URI): Promise<void> => {
			this._destroyChatState(chat.toString());
			clearWebAgentHistory(webAgentHistoryFile(this.environmentService, chat.toString()));
			clearWebAgentWorktree(webAgentWorktreeFile(this.environmentService, chat.toString()));
		},
		sendMessage: async (
			chat: URI,
			_prompt: string,
			workingDirectoriesOrDirectory: readonly URI[] | URI | undefined,
			_attachments?: readonly MessageAttachment[],
			_turnId?: string,
			_senderClientId?: string,
			_clientTypeOrContext?: unknown,
			_context?: URI | IAgentChatContext,
		): Promise<void> => {
			const chatKey = chat.toString();
			if (!this._chats.has(chatKey)) {
				this._chats.set(chatKey, chat);
			}
			// host 首轮发送前已 resolveWorkingDirectoryBeforeSend：worktree-isolation 会话
			// 此刻建好 worktree 并传进来。归一化成数组，取 index 0 作会话根。
			const workingDirectories = !workingDirectoriesOrDirectory
				? undefined
				: Array.isArray(workingDirectoriesOrDirectory)
					? workingDirectoriesOrDirectory
					: [workingDirectoriesOrDirectory];
			const workspaceRootUri = workingDirectories?.[0];
			if (workspaceRootUri) {
				this._chatWorktrees.set(chatKey, workspaceRootUri);
				// 落盘：host 的 restore（agentService._restoreSessionState）用 getChatMetadata
				// 的 workingDirectories 重建会话 state，跨重启只认磁盘——这里写盘，getChatMetadata
				// 内存 miss 时读回，避免重启后 worktree 丢失导致子进程 fallback 主仓库根。
				writeWebAgentWorktree(webAgentWorktreeFile(this.environmentService, chatKey), workspaceRootUri.fsPath);
			}
			// 首次发送 = provisional 会话的 materialization 收据：fire 一次 onDidMaterializeChat，
			// host 据此按 worktree 刷新 git 状态（Changes tab 只呈现会话内 diff），并落库持久化。
			// 若不上报，host 回退到整个仓库 diff（数千文件）——即此前 Changes 面板爆炸的根因。
			if (!this._materializedChats.has(chatKey)) {
				this._materializedChats.add(chatKey);
				this._chatModifiedAt.set(chatKey, Date.now());
				this._onDidMaterializeChatEmitter.fire({
					chat,
					workingDirectories,
					project: undefined,
				});
			}
			// 接口线第一炮：驱动 web-agent 子进程跑真实 AgentRunner（StubLlm），
			// 把流式事件逐帧转为 vscode Chat 面板可消费的协议 actions：
			//   - token   → markdown part + delta
			//   - tool_call/tool_result → ChatToolCallStart/Complete
			//   - interrupted → ChatTurnCancelled；error → ChatError；其余正常 done/turnComplete
			// 结束标记由事件流自行决定（interrupted/error/done），finally 按它收尾，
			// 而不是无条件 turnComplete——这样 abort 后面板显示「已中断」而非正常完。
			const turnId = _turnId ?? `${Date.now()}`;
			// 本轮 active model（changeModel/getModel 已记录于 _chatModels）——冻结语义下
			// env 仍由 spawn 时按 defaultModelId 注入，此处只为 getModel/未来展示用。
			this._lastChatKey = chat.toString();
			const existingModel = this._chatModels.get(chat.toString());
			if (!existingModel) {
				const defaultSelection = this._defaultModelSelection();
				if (defaultSelection) {
					this._chatModels.set(chat.toString(), defaultSelection);
				}
			}
			const startedAt = Date.now();
			const duration = (): number => Date.now() - startedAt;
			const fire = (action: ChatAction): void => {
				const signal: IAgentActionSignal = { kind: 'action', resource: chat, action };
				this._onDidChatProgress.fire(signal);
			};
			let appendedToPart = false;
			// 累计本轮 assistant 全文（token 拼接），供历史回传；无 token 则保持空。
			let assistantText = '';
			// 收尾终态：undefined=进行中；interrupted=用户/系统中断；error=本轮出错；done=正常完成。
			// 只取最后一个非进行中的终态（done/interrupted/error 谁后到谁为准）。
			let finalStatus: 'interrupted' | 'error' | 'done' | undefined;
			let finalError: ErrorInfo | undefined;
			const markFinal = (s: 'interrupted' | 'error' | 'done', err?: ErrorInfo): void => {
				finalStatus = s;
				if (err) {
					finalError = err;
				}
			};
			// 会话历史：优先内存 Map；跨重启恢复 —— 首次触达某 chat 且内存缺失时，从
			// `{userDataPath}/webagent/history/<hash>.jsonl` 惰性读回（disk 缺失→空）。
			// 保证多轮 sendMessage 的 LLM 上下文在进程重启后仍可续聊（P0#3）。
			const historyFile = webAgentHistoryFile(this.environmentService, chatKey);
			let history = this._sessionHistory.get(chatKey);
			if (!history) {
				history = loadWebAgentHistory(historyFile);
				this._sessionHistory.set(chatKey, history);
			}
			const eventSub = this._process.onDidEvent((event: WebAgentChildEvent) => {
				switch (event.type) {
					case 'token': {
						if (!appendedToPart) {
							appendedToPart = true;
							fire({
								type: ActionType.ChatResponsePart,
								turnId,
								part: { kind: ResponsePartKind.Markdown, id: turnId, content: '' },
							});
						}
						assistantText += event.text;
						fire({ type: ActionType.ChatDelta, turnId, partId: turnId, content: event.text });
						break;
					}
					case 'tool_call':
						fire({
							type: ActionType.ChatToolCallStart,
							turnId,
							toolCallId: event.callId,
							toolName: event.tool,
							displayName: event.tool,
						});
						break;
					case 'tool_result':
						fire({
							type: ActionType.ChatToolCallComplete,
							turnId,
							toolCallId: event.callId,
							result: toToolCallResult(event.result),
						});
						break;
					case 'done':
						markFinal('done');
						break;
					case 'interrupted':
						markFinal('interrupted');
						break;
					case 'error':
						markFinal('error', {
							errorType: 'webagent.run_error',
							message: event.message,
						});
						break;
					case 'thinking':
						// 当前不映射 reasoning part（可后续升级），仅提前终态。
						break;
					case 'human_in_the_loop': {
						// HITL 审批流：子进程命中黑名单/工作区切换/计划审批/ask_human → 在此抛
						// pending_confirmation signal → agentSideEffects 据此 dispatch ChatToolCallReady
						// → Chat 面板弹「允许/拒绝」；用户裁决经 respondToPermissionRequest 回传。
						const signal: IAgentToolPendingConfirmationSignal = {
							kind: 'pending_confirmation',
							chat,
							state: {
								toolCallId: event.callId,
								toolName: event.kind,
								displayName: event.kind === 'shell_approval' ? 'Shell 命令审批' : '人工确认',
								invocationMessage: event.prompt,
								status: ToolCallStatus.PendingConfirmation,
							},
							permissionKind: event.kind === 'shell_approval' ? 'shell' : 'custom-tool',
						};
						this._onDidChatProgress.fire(signal);
						break;
					}
				}
			});
			try {
				await this._process.run({
					input: _prompt,
					// 稳定 per-chat sessionId：子进程据此把会话注册进 InMemorySessionStore，
					// 供 workflow::run/session::set_title 等按 userId+sessionId 检索。
					sessionId: chatKey,
					// 用户隔离：GitHub 账号 login 作 userId（不同账号隔离其会话）。
					userId: await this._resolveUserId(),
					...(history.length > 0 ? { history } : {}),
					// 会话根（worktree）随本轮下发：子进程把它作为 RunParams.sandboxRoot /
					// writableRoots，使 fs::*/shell::exec 落在会话 worktree 内。
					...(workspaceRootUri ? { workspaceRoot: workspaceRootUri.fsPath } : {}),
				});
			} catch (err) {
				markFinal('error', {
					errorType: 'webagent.run_failed',
					message: err instanceof Error ? err.message : String(err),
				});
			} finally {
				eventSub.dispose();
				// 累计历史：本轮 user 输入 + 收尾前的 assistant 全文。
				const historyTail: Array<{ role: 'user' | 'assistant'; content: string }> = [
					{ role: 'user' as const, content: _prompt },
					...(appendedToPart ? [{ role: 'assistant' as const, content: assistantText }] : []),
				];
				this._sessionHistory.set(chat.toString(), [...history, ...historyTail]);
				// 落盘：本轮新增（user + assistant）追加到 jsonl，进程重启后可恢复。
				appendWebAgentHistory(historyFile, historyTail);
				if (finalStatus === 'error') {
					fire({
						type: ActionType.ChatError,
						turnId,
						duration: duration(),
						part: createErrorResponsePart(
							finalError ?? { errorType: 'webagent', message: 'Run failed' },
							false,
						),
					});
				} else if (finalStatus === 'interrupted') {
					fire({ type: ActionType.ChatTurnCancelled, turnId, duration: duration() });
				} else {
					// done（正常完成）或事件流未给出终态（老协议兜底）→ 按完成收尾。
					fire({ type: ActionType.ChatTurnComplete, turnId, duration: duration() });
				}
			}
		},
		abort: async (): Promise<void> => {
			// 面板停止按钮 → 子进程 stdin abort → stdin-server 中断当前 run（AbortController）。
			// 中断后子进程发 interrupted 事件并结束本轮，run() 同步 resolve（非进程退出）。
			await this._process.abort();
		},
		getModel: (chat: URI): ModelSelection | undefined => {
			const key = chat?.toString() ?? this._lastChatKey;
			return key ? this._chatModels.get(key) : undefined;
		},
		changeModel: async (chat: URI, model: ModelSelection): Promise<void> => {
			// 冻结语义：记录 per-chat selection；写回 config 的 defaultModelId ——
			// env（WAW_LLM_*）仍由 spawn 时按新 defaultModelId 注入，新开对话/重启生效。
			this._chatModels.set(chat.toString(), model);
			this._lastChatKey = chat.toString();
			if (model?.id) {
				setWebAgentDefaultModel(webAgentConfigPath(this.environmentService), model.id);
			}
		},
		changeAgent: async (): Promise<void> => {
			// no-op
		},
		getMessages: async (chat: URI): Promise<readonly Turn[]> => {
			// 会话恢复：把 _sessionHistory（user/assistant 文本对）还原成简化 Turn[]。
			// 足够 agentService 恢复标题（agentService.ts:911）与会话 hydrate（:3499）——
			// 每对 user/assistant 并成一个 Turn（user 消息 + markdown 回复 part）。
			const key = chat?.toString() ?? this._lastChatKey;
			if (!key) {
				return [];
			}
			// 磁盘兜底：跨进程重启后内存为空时从 jsonl 读回（materializeChat/sendMessage 会先回填，
			// 这里覆盖 describe/hydrate 先于它们的时序）。
			let entries = this._sessionHistory.get(key);
			if (!entries) {
				entries = loadWebAgentHistory(webAgentHistoryFile(this.environmentService, key));
				this._sessionHistory.set(key, entries);
			}
			const turns: Turn[] = [];
			for (let i = 0; i < entries.length; i++) {
				const entry = entries[i];
				if (entry.role !== 'user') {
					continue;
				}
				const next = entries[i + 1];
				const assistantText = next?.role === 'assistant' ? next.content : '';
				turns.push({
					id: `${i}`,
					message: {
						text: entry.content,
						origin: { kind: MessageKind.User },
					},
					responseParts: [
						{
							kind: ResponsePartKind.Markdown,
							id: `${i}`,
							content: assistantText,
						},
					],
					usage: undefined,
					state: TurnState.Complete,
				});
			}
			return turns;
		},
	};

	async materializeChat(
		chat: URI,
		_context: URI | IAgentChatContext,
		_providerData: string | undefined,
	): Promise<IAgentCreateChatResult | void> {
		const chatKey = chat.toString();
		this._chats.set(chatKey, chat);
		if (!this._chatCreatedAt.has(chatKey)) {
			this._chatCreatedAt.set(chatKey, Date.now());
			this._chatModifiedAt.set(chatKey, Date.now());
		}
		// restore 语义：跨重启恢复——chat 注册 + 模型兜底 + 磁盘历史读回内存，
		// 使 getMessages 与后续 sendMessage 能续聊（disk 缺失→空历史）。
		if (!this._chatModels.has(chatKey)) {
			const defaultSelection = this._defaultModelSelection();
			if (defaultSelection) {
				this._chatModels.set(chatKey, defaultSelection);
			}
		}
		if (!this._sessionHistory.has(chatKey)) {
			this._sessionHistory.set(
				chatKey,
				loadWebAgentHistory(webAgentHistoryFile(this.environmentService, chatKey)),
			);
		}
		// webagent 无自有 provider backing（providerData 恒 undefined），返回空 result；
		// host 见未回填 backing 会保留「无 backing」记录（见 agentService materialize 调用点）。
		return {};
	}

	async resolveChatConfig(
		_params: IAgentResolveChatConfigParams,
	): Promise<ResolveSessionConfigResult> {
		return { schema: { type: 'object', properties: {} }, values: {} };
	}

	getInheritedChatConfig(): Record<string, unknown> | undefined {
		return undefined;
	}

	async chatConfigCompletions(
		_params: IAgentChatConfigCompletionsParams,
	): Promise<SessionConfigCompletionsResult> {
		return { items: [] };
	}

	async getChatCustomizations(): Promise<readonly Customization[]> {
		return [];
	}

	async listChatsToMigrate(): Promise<AgentChatMigrationResult> {
		return [];
	}

	async getChatMetadata(
		chat: URI,
		_context: URI | IAgentChatContext,
		_providerData?: string,
		_options?: IAgentChatMetadataOptions,
	): Promise<IAgentChatMetadata | undefined> {
		const chatKey = chat.toString();
		// 不设 _chats 守卫：host 的 session registry 有记录而 provider 尚未被要求
		// materialize 时（跨重启 restore 时序，describe 先于 materializeChat），恒返回
		// 元数据可让 host 继续走恢复流程，否则报「could not describe ... yet」。
		// 时间戳取稳定记录；缺失时回退 now（restore 时序无更早来源）；磁盘历史由
		// 后续 materializeChat / getMessages 读回（disk 缺失 → 空白会话，不报错）。
		let worktree = this._chatWorktrees.get(chatKey);
		if (!worktree) {
			// 磁盘兜底：跨进程重启后内存为空时从 worktree 索引读回（首轮发送时写入），
			// 使 restore 的 summary.workingDirectories 保持 worktree 而非空/主仓库根。
			const diskWorktree = loadWebAgentWorktree(webAgentWorktreeFile(this.environmentService, chatKey));
			if (diskWorktree) {
				worktree = URI.file(diskWorktree);
				this._chatWorktrees.set(chatKey, worktree);
			}
		}
		// 时间戳取稳定记录（createChat/sendMessage 时写入），避免每次读取都 Date.now()；
		// workingDirectories 报真实会话根（worktree），host 据此定位会话 diff。
		// 不报 project：webagent 无自有 project 概念——此前把 chat 自身伪装成 project
		// 会让 host 的会话工作区 mislabel 成仓库根（Changes tab 爆炸的诱因之一）；
		// worktree-isolation 会话的 project 由 host 侧 sessionWorktreeProject 兜底。
		return {
			chat,
			startTime: this._chatCreatedAt.get(chatKey) ?? Date.now(),
			modifiedTime: this._chatModifiedAt.get(chatKey) ?? Date.now(),
			...(worktree ? { workingDirectories: [worktree] } : {}),
		};
	}

	getProtectedResources(): ProtectedResourceMetadata[] {
		return [];
	}

	async authenticate(_resource: string, _token: string): Promise<boolean> {
		return false;
	}

	// ----- 未实现方法：占位/no-op，供接口先在编译期不漏实现 -----

	getOrCreateActiveClient(
		_chat: URI,
		_context: URI | IAgentChatContext,
		client: { readonly clientId: string; readonly displayName?: string },
		_hostCustomizations?: readonly Customization[],
	): IActiveClient {
		// 最小实现：webagent 的工具面由子进程 ToolRegistry 驱动（list_tools / RunToolSurface），
		// 不消费 IActiveClient 的 tools/customizations 贡献，返回空句柄即可（赋值被忽略）。
		return {
			clientId: client.clientId,
			displayName: client.displayName,
			tools: [],
			customizations: [],
		};
	}

	removeActiveClient(): void {
		// no-op
	}

	onClientToolCallComplete(
		_chat: URI,
		_toolCallId: string,
		_result: ToolCallResult,
		_context?: URI | IAgentChatContext,
	): void {
		// no-op
	}

	respondToPermissionRequest(requestId: string, approved: boolean): void {
		// HITL 审批回传：面板「允许/拒绝」→ hitl_response 帧 → 子进程解锁挂起的 onHtl。
		// requestId 即子进程产出的 callId；'approve'/'deny' 与 Shift 端 isHitlApproved 对齐。
		this._process.hitlResponse(requestId, approved ? 'approve' : 'deny');
	}

	respondToUserInputRequest(_requestId: string, _response: ChatInputResponseKind, _answers?: Record<string, ChatInputAnswer>): void {
		// ask_human 自由文本问答不在本协议路径（AgentSignal 无 input_request 类信号）；当前
		// ask_human 走 pending_confirmation（approve=回答已被接收），故此处 no-op。
	}

	getTurnDiagnosticSnapshot(): IAgentTurnDiagnosticSnapshot | undefined {
		return undefined;
	}

	async shutdown(): Promise<void> {
		this._stderrSub?.dispose();
		this._process.dispose();
		this._discoveredChatsEmitter.dispose();
		this._onDidChatProgress.dispose();
		this._onDidMaterializeChatEmitter.dispose();
	}

	dispose(): void {
		this._stderrSub?.dispose();
		this._process.dispose();
		this._discoveredChatsEmitter.dispose();
		this._onDidChatProgress.dispose();
		this._onDidMaterializeChatEmitter.dispose();
	}
}

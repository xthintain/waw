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
import { ICopilotApiService } from './shared/copilotApiService.js';
import { WebAgentProcess, type WebAgentChildEvent, type WebAgentToolInfo } from '../../webAgent/node/webAgentProcess.js';
import {
	buildWebAgentChildEnvFromConfigs,
	loadWebAgentConfig,
	setWebAgentDefaultModel,
	webAgentConfigPath,
} from '../../webAgent/node/webAgentConfig.js';
import { IWebAgentLmBridgeRegistry } from './webAgentLmBridgeRegistry.js';
import type { IWebAgentLmProviderConfig } from '../common/agentHostWebAgentLm.js';
import {
	appendWebAgentHistory,
	clearWebAgentHistory,
	loadWebAgentHistory,
	webAgentHistoryFile,
} from '../../webAgent/node/webAgentHistory.js';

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

/**
 * web-agent service 仓库根目录（子进程 cwd 与 stdout-server 编译产物定位）。
 * 优先取环境变量 WAW_REPO_ROOT；否则回退当前 vscode 进程 cwd（桌面 dev/调试常见布局：
 * 从 web-agent 仓库根启动 Code OSS）。stdin-server 只读 tools + 内置 StubLlm，
 * 不依赖 DB / 配置，故 cwd 唯一影响是内置工具（如 shell::exec 默认目录）。
 */
const WEBAGENT_SERVICE_ROOT = process.env.WAW_REPO_ROOT ?? process.cwd();
const WEBAGENT_STDIN_SERVER_JS = 'services/agent-service/dist/cli/stdin-server.js';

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
	readonly onDidMaterializeChat = Event.None;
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

	/** renderer 桥 configs 变化的订阅，随 WebAgent 生命周期释放。 */
	private _bridgeSub: IDisposable | undefined;

	/** 惰性拉取并缓存的内置工具目录 promise（见 {@link getToolCatalog}）。undefined 表示未拉取。 */
	private _toolCatalog: Promise<readonly WebAgentToolInfo[]> | undefined;

	constructor(
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService,
		@ILogService private readonly logService: ILogService,
		@IAgentHostAuthenticationService private readonly authService: IAgentHostAuthenticationService,
		@IAgentHostGitHubEndpointService private readonly gitHubEndpointService: IAgentHostGitHubEndpointService,
		@ICopilotApiService private readonly copilotApiService: ICopilotApiService,
		@IWebAgentLmBridgeRegistry private readonly lmBridgeRegistry: IWebAgentLmBridgeRegistry,
	) {
		this._process = new WebAgentProcess({
			command: process.execPath,
			args: [WEBAGENT_STDIN_SERVER_JS],
			cwd: WEBAGENT_SERVICE_ROOT,
			// LLM env 优先取 renderer 桥推来的原生 vendor 配置（chatLanguageModels.json，
			// apiKey 已解码）；未注册任何原生分组（桥为空）时回退 config.json 旧流。
			env: buildWebAgentChildEnvFromConfigs(this.lmBridgeRegistry.getConfigs(), environmentService),
		});
		this._models.set(this._loadModelInfos(), undefined);

		// 统一日志：web-agent 子进程 stderr（pino JSON）逐行汇入 vscode ILogService，
		// 与 agent host 其余日志同源（日志文件 + 输出面板），带 [webAgent] 前缀。
		this._stderrSub = this._process.onDidStderrLine((line) => this._routeChildLog(line));

		// renderer 桥推送新的 provider configs（用户在 Models 面板增删改）时重读模型目录，
		// 让面板模型下拉即时反映。env 在首次 spawn 时已冻结，故 LLM 生效仍需新开对话/重启。
		this._bridgeSub = this.lmBridgeRegistry.onDidChangeConfigs(() => {
			this._models.set(this._loadModelInfos(), undefined);
		});
	}

	/**
	 * 读当前生效的 web-agent LLM provider 配置：优先 renderer 桥推来的原生 vendor 配置
	 * （chatLanguageModels.json，apiKey 已解码）；未注册任何原生分组（桥为空）时回退
	 * `{userDataPath}/webagent/config.json` 旧流（兼容）。
	 */
	private _currentProviderConfigs(): readonly IWebAgentLmProviderConfig[] {
		return this.lmBridgeRegistry.getConfigs();
	}

	/**
	 * 从生效的 provider 配置读 models → IAgentModelInfo[]。
	 * 面板模型下拉据此渲染（经 AgentSideEffects → RootAgentsChanged → AgentHostLanguageModelProvider）。
	 * 原生 vendor 分组未配置任何模型，且 config.json 旧流也无启用模型时，回退单个占位 stub，
	 * 避免下拉空 + 保持与旧面板兼容。
	 */
	private _loadModelInfos(): IAgentModelInfo[] {
		const configs = this._currentProviderConfigs();
		if (configs.length > 0) {
			const models = configs.flatMap((p) => p.models.map((m): IAgentModelInfo => ({
				provider: this.id,
				id: m.id,
				name: m.label ?? m.id,
				maxContextWindow: m.contextTokens ?? 128_000,
				supportsVision: false,
			})));
			if (models.length > 0) {
				return models;
			}
		}
		// 回退 config.json 旧流（无原生分组或原生分组无模型）。
		const config = loadWebAgentConfig(webAgentConfigPath(this.environmentService));
		const legacyModels = config.models
			.filter((m) => m.isEnabled !== false)
			.map((m): IAgentModelInfo => ({
				provider: this.id,
				id: m.id,
				name: m.label,
				maxContextWindow: m.contextTokens ?? 128_000,
				supportsVision: false,
			}));
		return legacyModels.length > 0 ? legacyModels : [WEBAGENT_FALLBACK_MODEL];
	}

	/** 生效 provider 配置的默认模型对应 ModelSelection（新会话/无显式选择时的兜底）。 */
	private _defaultModelSelection(): ModelSelection | undefined {
		const configs = this._currentProviderConfigs();
		for (const provider of configs) {
			if (provider.models.length > 0) {
				return { id: provider.models[0].id };
			}
		}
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
			this._chats.set(chat.toString(), chat);
			// 新会话模型：createChat 携带的 model（面板选中的）优先，其次 config 的 defaultModel。
			const selected = _options?.model ?? this._defaultModelSelection();
			if (selected) {
				this._chatModels.set(chat.toString(), selected);
			}
			return {};
		},
		disposeChat: async (chat: URI): Promise<void> => {
			this._chats.delete(chat.toString());
			this._chatModels.delete(chat.toString());
			this._sessionHistory.delete(chat.toString());
			// 会话销毁时清空磁盘历史，避免旧上下文残留污染新会话。
			clearWebAgentHistory(webAgentHistoryFile(this.environmentService, chat.toString()));
		},
		releaseChat: async (chat: URI): Promise<void> => {
			this._chats.delete(chat.toString());
			this._chatModels.delete(chat.toString());
			this._sessionHistory.delete(chat.toString());
			clearWebAgentHistory(webAgentHistoryFile(this.environmentService, chat.toString()));
		},
		sendMessage: async (
			chat: URI,
			_prompt: string,
			_workingDirectoriesOrDirectory: unknown,
			_attachments?: readonly MessageAttachment[],
			_turnId?: string,
			_senderClientId?: string,
			_clientTypeOrContext?: unknown,
			_context?: URI | IAgentChatContext,
		): Promise<void> => {
			if (!this._chats.has(chat.toString())) {
				this._chats.set(chat.toString(), chat);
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
			const chatKey = chat.toString();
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
			const entries = this._sessionHistory.get(key) ?? [];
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

	async materializeChat(): Promise<IAgentCreateChatResult | void> {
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
		return this._chats.has(chat.toString())
			? {
					chat,
					startTime: Date.now(),
					modifiedTime: Date.now(),
					project: { uri: chat, displayName: 'Web Agent' },
				}
			: undefined;
	}

	getProtectedResources(): ProtectedResourceMetadata[] {
		return [];
	}

	async authenticate(_resource: string, _token: string): Promise<boolean> {
		return false;
	}

	// ----- 未实现方法：占位/no-op，供接口先在编译期不漏实现 -----

	getOrCreateActiveClient(): IActiveClient {
		throw new Error('not implemented');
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
		this._bridgeSub?.dispose();
		this._process.dispose();
		this._discoveredChatsEmitter.dispose();
		this._onDidChatProgress.dispose();
	}

	dispose(): void {
		this._stderrSub?.dispose();
		this._bridgeSub?.dispose();
		this._process.dispose();
		this._discoveredChatsEmitter.dispose();
		this._onDidChatProgress.dispose();
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, disposableTimeout } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, IReference, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { constObservable, IObservable, ISettableObservable, observableValue } from '../../../base/common/observable.js';
import { mark } from '../../../base/common/performance.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { getDelayedChannel, IChannelClient, IChannelServer, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { Client as MessagePortClient } from '../../../base/parts/ipc/common/ipc.mp.js';
import { acquirePort, MessagePortAcquisitionError } from '../../../base/parts/ipc/electron-browser/ipc.mp.js';
import { ipcRenderer } from '../../../base/parts/sandbox/electron-browser/globals.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEnvironmentService } from '../../environment/common/environment.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { INotificationService } from '../../notification/common/notification.js';
import { AgentHostIpcChannelTransport } from '../browser/agentHostIpcChannelTransport.js';
import { AgentHostClientState, AgentHostProtocolClient } from '../browser/agentHostProtocolClient.js';
import { AhpJsonlLogger } from '../common/ahpJsonlLogger.js';
import { AGENT_HOST_CLIENT_BYOK_LM_CHANNEL, AgentHostClientByokLmChannel, NullAgentHostClientByokLmChannel } from '../common/agentHostClientByokLmChannel.js';
import { getAgentHostClientType } from '../common/agentHostClientInfo.js';
import { AGENT_HOST_CLIENT_PROXY_CHANNEL, AgentHostClientProxyChannel } from '../common/agentHostClientProxyChannel.js';
import { LOCAL_AGENT_HOST_RESOURCE_IDENTITY } from '../common/agentHostResourceService.js';
import { identityAgentHostResourceUriMapper } from '../common/agentHostUri.js';
import { AgentHostStartupTelemetry } from '../common/agentHostStartupTelemetry.js';
import { AgentHostClientConnectionKind } from '../common/agentHostTelemetry.js';
import {
	AgentHostAhpJsonlLoggingSettingId,
	type AgentHostDebugLogsArtifactKind,
	AgentHostIpcChannels,
	AgentHostIdleShutdownSettingId,
	AgentHostOTelPolicyIpcChannel,
	AgentHostRestartIpcChannel,
	AgentHostStopIpcChannel,
	AgentHostStoppedIpcChannel,
	AgentHostWillRestartIpcChannel,
	AgentSession,
	IAgentCreateChatRequestOptions,
	IAgentCreateSessionConfig,
	IAgentHostInspectInfo,
	type IAgentHostDebugLogsArtifact,
	IAgentHostManagementService,
	IAgentHostManagedSettingsDiagnostics,
	IAgentHostNetworkDiagnosticsInfo,
	IAgentHostNetworkFetchResult,
	IAgentHostService,
	IAgentHostSocketInfo,
	IAgentResolveSessionConfigParams,
	IAgentSessionConfigCompletionsParams,
	IAgentSessionMetadata,
	AuthenticateParams,
	AuthenticateResult,
	IMcpNotification,
	readAgentHostOTelPolicySettings,
	type IAgentHostDebugLogsChunk,
} from '../common/agentService.js';
import type { IRemoteWatchHandle } from '../common/agentHostFileSystemProvider.js';
import type { IActiveSubscriptionInfo, IAgentSubscription } from '../common/state/agentSubscription.js';
import type { CompletionsParams, CompletionsResult, ContentEncoding, CreateTerminalParams, ResolveSessionConfigResult, SessionConfigCompletionsResult } from '../common/state/protocol/commands.js';
import type { Implementation, InitializeResult } from '../common/state/protocol/common/commands.js';
import { NonReconnectableTransportError } from '../common/state/sessionTransport.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../common/state/protocol/channels-changeset/commands.js';
import type { FetchAutomationRunsParams, FetchAutomationRunsResult, ListAutomationTriggerDefinitionsParams, ListAutomationTriggerDefinitionsResult, RunAutomationParams, RunAutomationResult } from '../common/state/protocol/channels-automation/commands.js';
import type { CreateResourceWatchParams, CreateResourceWatchResult, ResourceCopyParams, ResourceCopyResult, ResourceDeleteParams, ResourceDeleteResult, ResourceListResult, ResourceMkdirParams, ResourceMkdirResult, ResourceMoveParams, ResourceMoveResult, ResourceReadResult, ResourceResolveParams, ResourceResolveResult, ResourceWriteParams, ResourceWriteResult } from '../common/state/sessionProtocol.js';
import type { ActionEnvelope, ChatAction, ClientAnnotationsAction, ClientAutomationAction, ClientAutomationRunAction, ClientChangesetAction, INotification, IRootConfigChangedAction, SessionAction, TerminalAction } from '../common/state/sessionActions.js';
import { StateComponents, type ComponentToState, type RootState } from '../common/state/sessionState.js';

const LOG_PREFIX = '[AgentHost:renderer]';

function notifyOnFatalAgentHostStartError(notificationService: INotificationService): void {
	notificationService.error(localize(
		'agentHost.startFailed',
		"The Agent Host failed to start. Restart the application to try again. See the logs for details."
	));
}

/**
 * Keeps management-channel calls on the same MessagePort generation as the
 * connected AHP transport.
 */
export class LocalAgentHostManagementConnection extends Disposable {

	private _generation = this._createGeneration();
	private _pending: { readonly generation: DeferredPromise<IChannelClient>; readonly client: IChannelClient } | undefined;

	constructor() {
		super();
		this._register(toDisposable(() => this.closed('Local agent host service was disposed.')));
	}

	client(): Promise<IChannelClient> {
		return this._generation.p;
	}

	acquire<T extends IChannelClient>(client: Promise<T>): Promise<T> {
		const generation = this._generation;
		return client.then(value => {
			if (this._generation === generation) {
				this._pending = { generation, client: value };
			}
			return value;
		});
	}

	connected(): void {
		const pending = this._pending;
		this._pending = undefined;
		if (pending?.generation === this._generation) {
			void this._generation.complete(pending.client);
		}
	}

	reconnecting(): void {
		this._pending = undefined;
		const previous = this._generation;
		this._generation = this._createGeneration();
		void previous.error(new Error('Local agent host connection is reconnecting.'));
	}

	closed(message = 'Local agent host connection closed.'): void {
		this._pending = undefined;
		if (this._generation.isSettled) {
			this._generation = this._createGeneration();
		}
		void this._generation.error(new Error(message));
	}

	private _createGeneration(): DeferredPromise<IChannelClient> {
		const generation = new DeferredPromise<IChannelClient>();
		generation.p.then(undefined, () => { });
		return generation;
	}
}

/**
 * Renderer-side implementation of {@link IAgentHostService} for the local
 * agent host. State and request traffic use AHP over the Protocol channel;
 * management remains on the narrow Management IPC channel.
 */
export class LocalAgentHostServiceClient extends Disposable implements IAgentHostService {
	declare readonly _serviceBrand: undefined;

	readonly clientId = generateUuid();
	get resourceUris() { return this._protocolClient?.resourceUris ?? identityAgentHostResourceUriMapper; }

	private readonly _clientStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly _managementConnection = this._register(new LocalAgentHostManagementConnection());
	private readonly _ahpLogger: AhpJsonlLogger | undefined;
	private _protocolClient: AgentHostProtocolClient | undefined;
	private _connectStarted = false;
	private _didAcquireInitialMessagePort = false;
	private _didConnectInitially = false;
	private _didStartInitialSessionList = false;
	private _didCompleteInitialSessionList = false;
	private _startupTelemetry: AgentHostStartupTelemetry | undefined;

	/** 当前 protocol client 的监听集合——连接重建（stop→restart）时整体丢弃，避免旧 client 事件泄漏。 */
	private readonly _protocolListeners = this._register(new MutableDisposable<DisposableStore>());
	/** 计时器 store：disposableTimeout 经 store 挂载，重新武装时整体清除，避免 GC 泄漏告警。 */
	private readonly _idleTimerStore = this._register(new DisposableStore());
	/** 最近一次用户活动时间（host RPC / 流入 action/notification）。 */
	private _lastActivityAt = Date.now();

	private readonly _onAgentHostExit = this._register(new Emitter<number>());
	readonly onAgentHostExit = this._onAgentHostExit.event;
	private readonly _onAgentHostStart = this._register(new Emitter<void>());
	readonly onAgentHostStart = this._onAgentHostStart.event;

	private readonly _authenticationPending: ISettableObservable<boolean> = observableValue('authenticationPending', true);
	readonly authenticationPending: IObservable<boolean> = this._authenticationPending;
	private _authenticationSettled = false;
	private readonly _noopRootState: IAgentSubscription<RootState> = {
		value: undefined,
		verifiedValue: undefined,
		onDidChange: Event.None,
		onWillApplyAction: Event.None,
		onDidApplyAction: Event.None,
	};

	constructor(
		private readonly _clientInfo: Implementation,
		@ILogService private readonly _logService: ILogService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@INotificationService private readonly _notificationService: INotificationService,
	) {
		super();
		this._ahpLogger = this._configurationService.getValue<boolean>(AgentHostAhpJsonlLoggingSettingId)
			? this._register(this._instantiationService.createInstance(AhpJsonlLogger, {
				logsHome: environmentService.logsHome,
				connectionId: this.clientId,
				transport: 'local',
			}))
			: undefined;

		// The main process tears the agent host down before restarting it; drop the
		// current transport eagerly so the protocol client reconnects instead of
		// treating the port going away as an unexpected failure.
		const onWillRestart = () => {
			if (!this._protocolClient?.reconnectFromClosed()) {
				this._protocolClient?.notifyTransportClosed();
			}
		};
		ipcRenderer.on(AgentHostWillRestartIpcChannel, onWillRestart);
		this._register(toDisposable(() => ipcRenderer.removeListener(AgentHostWillRestartIpcChannel, onWillRestart)));

		// 主进程因空闲主动关停 host（不同于崩溃/手动 restart）：所有窗口丢弃 protocol client，
		// 避免自动重连把 host 秒拉回来；下次 RPC 经惰性 _requireClient 重新启动。
		const onStopped = () => this._resetAfterIntentionalStop();
		ipcRenderer.on(AgentHostStoppedIpcChannel, onStopped);
		this._register(toDisposable(() => ipcRenderer.removeListener(AgentHostStoppedIpcChannel, onStopped)));

		// host 启动/重启后重新武装空闲计时（startAgentHost 内也会 markActivity，这里兜底重建连接场景）。
		this._register(this.onAgentHostStart(() => this._markActivity()));
	}

	startAgentHost(): void {
		if (!this._protocolClient) {
			mark('code/agentHost/willStart');
			this._startupTelemetry = this._register(this._instantiationService.createInstance(
				AgentHostStartupTelemetry,
				getAgentHostClientType(this._clientInfo),
				AgentHostClientConnectionKind.Local,
				() => StopWatch.create(true),
				(callback, timeoutMs) => disposableTimeout(callback, timeoutMs),
			));
			const protocolClient = this._instantiationService.createInstance(
				AgentHostProtocolClient,
				LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
				() => this._createTransport(),
				{ clientId: this.clientId, clientInfo: this._clientInfo },
			);
			this._protocolClient = this._register(protocolClient);

			// 每连接一组监听；连接重建（空闲 stop → 再启动）时随 _protocolListeners 丢弃。
			const listeners = new DisposableStore();
			listeners.add(protocolClient.onDidChangeConnectionState(state => this._handleConnectionState(state)));
			listeners.add(protocolClient.onDidFatalClose(() => {
				if (!this._didConnectInitially) {
					notifyOnFatalAgentHostStartError(this._notificationService);
				}
			}));
			// 流入活动 = 用户在用（含运行中 turn 的 root/progress 通知）→ 重置空闲计时。
			// 变更集（changeset/*）通道是 host 自刷心跳（文件监听→git 刷新→diff 推送），
			// 不属于用户活动，计入会让空闲计时永不复位。
			listeners.add(protocolClient.onDidAction(action => {
				if (this._isChangesetChannel(action.channel)) {
					return;
				}
				this._markActivity();
			}));
			listeners.add(protocolClient.onDidNotification(() => this._markActivity()));
			listeners.add(protocolClient.onMcpNotification(() => this._markActivity()));
			this._protocolListeners.value = listeners;
			this._markActivity();
		}

		void this._connect().catch(error => {
			this._logService.error(`${LOG_PREFIX} Protocol connection failed`, error);
		});
	}

	private async _connect(): Promise<void> {
		if (this._connectStarted) {
			return;
		}
		this._connectStarted = true;
		await this._requireClient().connect();
	}

	private _createTransport(): AgentHostIpcChannelTransport {
		const clientPromise = this._acquireClient();
		return new AgentHostIpcChannelTransport(
			getDelayedChannel(clientPromise.then(client => client.getChannel(AgentHostIpcChannels.Protocol))),
			this._ahpLogger,
			AgentHostClientConnectionKind.Local,
		);
	}

	private _acquireClient(): Promise<MessagePortClient> {
		return this._managementConnection.acquire(this._doAcquireClient());
	}

	private async _doAcquireClient(): Promise<MessagePortClient> {
		this._logService.info(`${LOG_PREFIX} Acquiring MessagePort to agent host...`);
		this._forwardOTelPolicy();
		let port: MessagePort;
		try {
			port = await acquirePort('vscode:createAgentHostMessageChannel', 'vscode:createAgentHostMessageChannelResult');
		} catch (error) {
			if (error instanceof MessagePortAcquisitionError && error.fatal) {
				throw new NonReconnectableTransportError(error.message);
			}
			throw error;
		}
		if (this._store.isDisposed) {
			port.close();
			throw new Error('Local agent host service was disposed during connection.');
		}
		if (!this._didAcquireInitialMessagePort) {
			this._didAcquireInitialMessagePort = true;
			this._startupTelemetry?.messagePortAcquired();
			mark('code/agentHost/didAcquireMessagePort');
		}
		this._logService.info(`${LOG_PREFIX} MessagePort acquired, creating client...`);

		const store = new DisposableStore();
		try {
			const client = store.add(new MessagePortClient(port, this.clientId));
			registerAgentHostClientChannels(
				client,
				this._instantiationService,
				this._logService,
			);
			this._clientStore.value = store;
			return client;
		} catch (error) {
			store.dispose();
			throw error;
		}
	}

	private _forwardOTelPolicy(): void {
		ipcRenderer.send(AgentHostOTelPolicyIpcChannel, readAgentHostOTelPolicySettings(this._configurationService));
	}

	private _handleConnectionState(state: AgentHostClientState): void {
		if (this._store.isDisposed) {
			return;
		}
		if (state === AgentHostClientState.Connected) {
			this._managementConnection.connected();
			this._startupTelemetry?.protocolConnected();
			if (!this._didConnectInitially) {
				this._didConnectInitially = true;
				mark('code/agentHost/didConnect');
			}
			this._logService.info(`${LOG_PREFIX} Protocol connection established; clientId=${this._requireClient().clientId}`);
			this._onAgentHostStart.fire();
		} else if (state === AgentHostClientState.Reconnecting || state === AgentHostClientState.Incompatible || state === AgentHostClientState.Closed) {
			this._clientStore.clear();
			if (state === AgentHostClientState.Reconnecting) {
				this._managementConnection.reconnecting();
			} else {
				this._startupTelemetry?.connectionFailed();
				this._managementConnection.closed(state === AgentHostClientState.Incompatible
					? 'Local agent host protocol is incompatible.'
					: 'Local agent host connection closed.');
			}
			this._onAgentHostExit.fire(0);
		}
	}

	/**
	 * 惰性确保 protocol client（用才启）：host 未运行时首次 RPC 即拉起。
	 * 首个 RPC 会排队进 outbox，握手完成后 flush（见 AgentHostProtocolClient._dispatchRequest）。
	 */
	private _requireClient(): AgentHostProtocolClient {
		if (!this._protocolClient) {
			this.startAgentHost();
		}
		return this._protocolClient!;
	}

	setAuthenticationPending(pending: boolean): void {
		if (this._authenticationSettled) {
			return;
		}
		if (!pending) {
			this._authenticationSettled = true;
			this._startupTelemetry?.authenticationSettled();
		}
		this._authenticationPending.set(pending, undefined);
	}

	get initializeResult(): IObservable<InitializeResult | undefined> {
		return this._protocolClient?.initializeResult ?? constObservable(undefined);
	}

	get rootState(): IAgentSubscription<RootState> {
		return this._protocolClient?.rootState ?? this._noopRootState;
	}

	get onDidAction(): Event<ActionEnvelope> {
		return this._protocolClient?.onDidAction ?? Event.None;
	}

	get onDidNotification(): Event<INotification> {
		return this._protocolClient?.onDidNotification ?? Event.None;
	}

	get onMcpNotification(): Event<IMcpNotification> {
		return this._protocolClient?.onMcpNotification ?? Event.None;
	}

	getSubscription<T extends StateComponents>(kind: T, resource: URI, owner: string): IReference<IAgentSubscription<ComponentToState[T]>> {
		return this._requireClient().getSubscription<ComponentToState[T]>(kind, resource, owner);
	}

	getSubscriptionUnmanaged<T extends StateComponents>(kind: T, resource: URI): IAgentSubscription<ComponentToState[T]> | undefined {
		return this._protocolClient?.getSubscriptionUnmanaged<ComponentToState[T]>(kind, resource);
	}

	getInflightSessionCreate(resource: URI): Promise<unknown> | undefined {
		return this._protocolClient?.getInflightSessionCreate(resource);
	}

	getActiveSubscriptions(): readonly IActiveSubscriptionInfo[] {
		return this._protocolClient?.getActiveSubscriptions() ?? [];
	}

	dispatch(channel: string, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction): void {
		// 不主动起 host：dispatch 是 fire-and-forget 事件（如 assignment context 转发），
		// host 未运行时静默丢弃——host 启动后 onAgentHostStart 会重新转发。
		this._protocolClient?.dispatch(channel, action);
	}

	authenticate(params: AuthenticateParams): Promise<AuthenticateResult> {
		return this._requireClient().authenticate(params);
	}

	listSessions(): Promise<IAgentSessionMetadata[]> {
		this._startupTelemetry?.sessionListRequested();
		if (!this._didStartInitialSessionList) {
			this._didStartInitialSessionList = true;
			mark('code/agentHost/willListSessions');
		}
		return this._requireClient().listSessions().then(
			sessions => {
				this._startupTelemetry?.sessionListSucceeded();
				if (!this._didCompleteInitialSessionList) {
					this._didCompleteInitialSessionList = true;
					mark('code/agentHost/didListSessions');
				}
				return sessions;
			},
			error => {
				this._startupTelemetry?.sessionListFailed();
				throw error;
			},
		);
	}

	createSession(config?: IAgentCreateSessionConfig): Promise<URI> {
		if (config && hasSessionExtensions(config)) {
			if (!config.provider) {
				throw new Error('Cannot create local agent host session without a provider.');
			}
			const session = config.session ?? AgentSession.uri(config.provider, generateUuid());
			const promise = this._getManagementService().createSessionWithExtensions({ ...config, session });
			this._requireClient().trackSessionCreate(session, promise);
			return promise;
		}
		return this._requireClient().createSession(config);
	}

	createDetachedWorktree(session: URI, prompt: string): Promise<{ handle: string; worktree: URI }> {
		return this._getManagementService().createDetachedWorktree(session, prompt);
	}

	setDetachedWorktreeArchived(handle: string, archived: boolean): Promise<void> {
		return this._getManagementService().setDetachedWorktreeArchived(handle, archived);
	}

	claimDetachedWorktree(handle: string): Promise<void> {
		return this._getManagementService().claimDetachedWorktree(handle);
	}

	deleteDetachedWorktree(handle: string): Promise<void> {
		return this._getManagementService().deleteDetachedWorktree(handle);
	}

	reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[]): Promise<void> {
		return this._getManagementService().reconcileDetachedWorktrees(scope, activeHandles);
	}

	resolveSessionConfig(params: IAgentResolveSessionConfigParams): Promise<ResolveSessionConfigResult> {
		return this._requireClient().resolveSessionConfig(params);
	}

	sessionConfigCompletions(params: IAgentSessionConfigCompletionsParams): Promise<SessionConfigCompletionsResult> {
		return this._requireClient().sessionConfigCompletions(params);
	}

	completions(params: CompletionsParams): Promise<CompletionsResult> {
		return this._requireClient().completions(params);
	}

	listAutomationTriggerDefinitions(params: ListAutomationTriggerDefinitionsParams): Promise<ListAutomationTriggerDefinitionsResult> {
		return this._requireClient().listAutomationTriggerDefinitions(params);
	}

	runAutomation(params: RunAutomationParams): Promise<RunAutomationResult> {
		return this._requireClient().runAutomation(params);
	}

	fetchAutomationRuns(params: FetchAutomationRunsParams): Promise<FetchAutomationRunsResult> {
		return this._requireClient().fetchAutomationRuns(params);
	}

	getCompletionTriggerCharacters(): Promise<readonly string[]> {
		return this._requireClient().getCompletionTriggerCharacters();
	}

	disposeSession(session: URI): Promise<void> {
		return this._requireClient().disposeSession(session);
	}

	createChat(session: URI, chat: URI, options?: IAgentCreateChatRequestOptions): Promise<void> {
		if (options && hasChatExtensions(options)) {
			return this._getManagementService().createChatWithExtensions(session, chat, options);
		}
		return this._requireClient().createChat(session, chat, options);
	}

	disposeChat(chat: URI): Promise<void> {
		return this._requireClient().disposeChat(chat);
	}

	createTerminal(params: CreateTerminalParams): Promise<void> {
		return this._requireClient().createTerminal(params);
	}

	disposeTerminal(terminal: URI): Promise<void> {
		return this._requireClient().disposeTerminal(terminal);
	}

	invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
		return this._requireClient().invokeChangesetOperation(params);
	}

	handleMcpRequest(channel: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
		return this._requireClient().handleMcpRequest(channel, method, params);
	}

	resourceList(uri: URI): Promise<ResourceListResult> {
		return this._requireClient().resourceList(uri);
	}

	resourceRead(uri: URI, encoding?: ContentEncoding): Promise<ResourceReadResult> {
		return this._requireClient().resourceRead(uri, encoding);
	}

	resourceWrite(params: ResourceWriteParams): Promise<ResourceWriteResult> {
		return this._requireClient().resourceWrite(params);
	}

	resourceCopy(params: ResourceCopyParams): Promise<ResourceCopyResult> {
		return this._requireClient().resourceCopy(params);
	}

	resourceDelete(params: ResourceDeleteParams): Promise<ResourceDeleteResult> {
		return this._requireClient().resourceDelete(params);
	}

	resourceMove(params: ResourceMoveParams): Promise<ResourceMoveResult> {
		return this._requireClient().resourceMove(params);
	}

	resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult> {
		return this._requireClient().resourceResolve(params);
	}

	resourceMkdir(params: ResourceMkdirParams): Promise<ResourceMkdirResult> {
		return this._requireClient().resourceMkdir(params);
	}

	createResourceWatch(params: CreateResourceWatchParams): Promise<CreateResourceWatchResult> {
		return this._requireClient().createResourceWatch(params);
	}

	watchResource(params: CreateResourceWatchParams): Promise<IRemoteWatchHandle> {
		return this._requireClient().watchResource(params);
	}

	getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo> {
		return this._getManagementService().getNetworkDiagnosticsInfo();
	}

	getManagedSettingsDiagnostics(): Promise<readonly IAgentHostManagedSettingsDiagnostics[]> {
		return this._getManagementService().getManagedSettingsDiagnostics();
	}

	diagnosticsFetch(url: string): Promise<IAgentHostNetworkFetchResult> {
		return this._getManagementService().diagnosticsFetch(url);
	}

	getSessionStateFile(session: URI, chat?: URI): Promise<URI | undefined> {
		return this._getManagementService().getSessionStateFile(session, chat);
	}

	collectDebugLogs(session: URI | undefined, kind: AgentHostDebugLogsArtifactKind, chat?: URI): Promise<IAgentHostDebugLogsArtifact> {
		return this._getManagementService().collectDebugLogs(session, kind, chat);
	}

	readDebugLogsChunk(resource: URI, position: number): Promise<IAgentHostDebugLogsChunk> {
		return this._getManagementService().readDebugLogsChunk(resource, position);
	}

	async restartAgentHost(): Promise<void> {
		this._forwardOTelPolicy();
		ipcRenderer.send(AgentHostRestartIpcChannel);
	}

	/**
	 * 空闲回收：请求主进程优雅关停本地 agent host，并丢弃本窗口的 protocol client
	 * （解除自动重连）。下次任何 RPC 经惰性 {@link _requireClient} 重新启动 host。
	 */
	stopAgentHost(): void {
		this._idleTimerStore.clear();
		if (!this._protocolClient) {
			return;
		}
		ipcRenderer.send(AgentHostStopIpcChannel);
		this._resetAfterIntentionalStop();
	}

	/**
	 * Intentional-stop 复位：丢弃 protocol client 及其监听，重置连接/telemetry 标志，
	 * 并让 management connection 换代（下次 connect 拿到全新一代，旧代已结算）。
	 * 与崩溃/手动 restart 的重连路径（onWillRestart → reconnectFromClosed）互斥：
	 * 空闲关停后不自动重连，避免 host 被秒拉回。
	 */
	private _resetAfterIntentionalStop(): void {
		if (!this._protocolClient) {
			return;
		}
		this._protocolListeners.clear();
		this._protocolClient.dispose();
		this._protocolClient = undefined;
		this._clientStore.clear();
		this._managementConnection.reconnecting();
		this._connectStarted = false;
		this._didAcquireInitialMessagePort = false;
		this._didConnectInitially = false;
		this._didStartInitialSessionList = false;
		this._didCompleteInitialSessionList = false;
		this._onAgentHostExit.fire(0);
	}

	/** 用户活动（host RPC/流入事件）：刷新时间戳并重新武装空闲计时。 */
	private _markActivity(): void {
		this._lastActivityAt = Date.now();
		this._armIdleTimer();
	}

	/**
	 * 按 `chat.agentHost.idleShutdownMinutes`（0=关）武装空闲回收计时。
	 * 到点仍无活动（且无会话视图订阅）→ {@link stopAgentHost}。
	 */
	private _armIdleTimer(): void {
		this._idleTimerStore.clear();
		if (!this._protocolClient) {
			return;
		}
		const minutes = this._configurationService.getValue<number>(AgentHostIdleShutdownSettingId);
		if (!minutes || minutes <= 0) {
			return;
		}
		const remainingMs = minutes * 60_000 - (Date.now() - this._lastActivityAt);
		if (remainingMs <= 0) {
			this._shutdownWhenIdle();
			return;
		}
		disposableTimeout(() => {
			this._shutdownWhenIdle();
		}, remainingMs, this._idleTimerStore);
	}

	/**
	 * 后台订阅（Session/Changeset 两类）不构成「会话视图打开」：会话列表行的摘要订阅与
	 * 默认变更集订阅在列表可见期间常驻，若把它们当作用，host 永远不会空闲回收。
	 * Chat/Terminal/Automation* 等才是真正的内容视图（打开即订阅、关闭即释放）。
	 */
	private _hasActiveViewSubscriptions(): boolean {
		return this.getActiveSubscriptions().some(sub =>
			sub.refCount > 0
			&& sub.kind !== StateComponents.Session
			&& sub.kind !== StateComponents.Changeset
		);
	}

	/** 变更集通道名（如 `webagent:/<session>/changeset/uncommitted`）——host 自刷心跳，非用户活动。 */
	private _isChangesetChannel(channel: string): boolean {
		return channel.includes('/changeset/');
	}

	private _shutdownWhenIdle(): void {
		if (!this._protocolClient) {
			return;
		}
		if (this._hasActiveViewSubscriptions()) {
			// 有打开的会话视图：视为在用，重新武装（视图关闭后下一个空闲窗口再判定）。
			this._lastActivityAt = Date.now();
			this._armIdleTimer();
			return;
		}
		this.stopAgentHost();
	}

	startWebSocketServer(): Promise<IAgentHostSocketInfo> {
		return this._getManagementService().startWebSocketServer();
	}

	getInspectInfo(tryEnable: boolean): Promise<IAgentHostInspectInfo | undefined> {
		return this._getManagementService().getInspectInfo(tryEnable);
	}

	private _getManagementService(): IAgentHostManagementService {
		return ProxyChannel.toService<IAgentHostManagementService>(
			getDelayedChannel(this._managementConnection.client().then(client => client.getChannel(AgentHostIpcChannels.Management)))
		);
	}
}

function hasSessionExtensions(config: IAgentCreateSessionConfig): boolean {
	return config.model !== undefined || config.agent !== undefined || config.importConversation !== undefined;
}

function hasChatExtensions(options: IAgentCreateChatRequestOptions): boolean {
	return options.title !== undefined || options.model !== undefined;
}

/**
 * Registers local-only IPC reverse channels for one renderer connection.
 */
export function registerAgentHostClientChannels(
	client: IChannelServer,
	instantiationService: IInstantiationService,
	logService: ILogService,
): void {
	client.registerChannel(AGENT_HOST_CLIENT_PROXY_CHANNEL, instantiationService.createInstance(AgentHostClientProxyChannel));

	try {
		client.registerChannel(AGENT_HOST_CLIENT_BYOK_LM_CHANNEL, instantiationService.createInstance(AgentHostClientByokLmChannel));
	} catch (error) {
		logService.warn(`${LOG_PREFIX} BYOK language-model bridge not registered for this window. ${error instanceof Error ? error.message : String(error)}`);
		client.registerChannel(AGENT_HOST_CLIENT_BYOK_LM_CHANNEL, new NullAgentHostClientByokLmChannel());
	}

}

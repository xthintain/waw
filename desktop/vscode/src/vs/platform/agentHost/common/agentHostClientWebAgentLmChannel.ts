/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Throttler } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { IChannel, IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { ILogService } from '../../log/common/log.js';
import { IAgentHostWebAgentLmHandler, IWebAgentLmBridgeConnection, IWebAgentLmProviderConfig } from './agentHostWebAgentLm.js';

/**
 * IPC channel name used for in-process agent-host → renderer reverse web-agent
 * LLM-configuration RPCs, mirroring `AGENT_HOST_CLIENT_BYOK_LM_CHANNEL`. The
 * renderer registers a server channel under this name on its
 * `MessagePortClient`; the agent host reaches it via `server.getChannel`.
 */
export const AGENT_HOST_CLIENT_WEB_AGENT_LM_CHANNEL = 'agentHostClientWebAgentLm';

/**
 * Wraps an {@link IChannel} into an {@link IWebAgentLmBridgeConnection}. The
 * node end of the bridge: `onDidChangeConfigs` is the renderer's pushed
 * resolved config snapshot stream.
 */
export function createAgentHostClientWebAgentLmConnection(channel: IChannel): IWebAgentLmBridgeConnection {
	return {
		onDidChangeConfigs: channel.listen<IWebAgentLmProviderConfig[]>('configs'),
	};
}

/**
 * Server-side channel for in-process reverse web-agent LLM-configuration RPCs
 * from the local agent host. Serves the pushed `configs` snapshot stream from
 * the renderer's {@link IAgentHostWebAgentLmHandler}.
 */
export class AgentHostClientWebAgentLmChannel implements IServerChannel {

	constructor(
		@IAgentHostWebAgentLmHandler private readonly _handler: IAgentHostWebAgentLmHandler,
		@ILogService private readonly _logService: ILogService,
	) { }

	listen<T>(_ctx: unknown, event: string): Event<T> {
		if (event === 'configs') {
			return this._configsSnapshotEvent() as Event<T>;
		}
		throw new Error(`No event '${event}' on AgentHostClientWebAgentLmChannel`);
	}

	/**
	 * A snapshot stream of the renderer's resolved web-agent provider configs:
	 * emits the current configs when a subscriber attaches, then re-emits
	 * whenever the handler reports a change. Resolution is renderer-local, so
	 * the node side only ever receives.
	 *
	 * A {@link Throttler} serializes overlapping publishes and coalesces bursts.
	 */
	private _configsSnapshotEvent(): Event<IWebAgentLmProviderConfig[]> {
		const store = new DisposableStore();
		const throttler = store.add(new Throttler());
		const emitter = store.add(new Emitter<IWebAgentLmProviderConfig[]>({
			onDidAddFirstListener: () => {
				if (this._handler.onDidChangeConfigs) {
					store.add(this._handler.onDidChangeConfigs(() => void publish()));
				}
				void publish();
			},
			onDidRemoveLastListener: () => store.dispose(),
		}));
		const publish = () => {
			if (store.isDisposed) {
				return;
			}
			throttler.queue(async () => {
				try {
					const configs = await this._handler.listConfigs();
					if (!store.isDisposed) {
						emitter.fire(configs);
					}
				} catch (err) {
					this._logService.warn('AgentHostClientWebAgentLmChannel: failed to resolve web-agent provider configs from the renderer', err);
				}
			});
		};
		return emitter.event;
	}

	async call<T>(_ctx: unknown, command: string): Promise<T> {
		throw new Error(`Unknown command '${command}' on AgentHostClientWebAgentLmChannel`);
	}
}

export class NullAgentHostClientWebAgentLmChannel implements IServerChannel {

	listen<T>(_ctx: unknown, event: string): Event<T> {
		if (event === 'configs') {
			return Event.None;
		}
		throw new Error(`No event '${event}' on NullAgentHostClientWebAgentLmChannel`);
	}

	async call<T>(_ctx: unknown, command: string): Promise<T> {
		throw new Error(`No command '${command}' on NullAgentHostClientWebAgentLmChannel`);
	}
}

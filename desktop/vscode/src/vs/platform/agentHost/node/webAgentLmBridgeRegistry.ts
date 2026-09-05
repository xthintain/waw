/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IWebAgentLmBridgeConnection, IWebAgentLmProviderConfig } from '../common/agentHostWebAgentLm.js';

export const IWebAgentLmBridgeRegistry = createDecorator<IWebAgentLmBridgeRegistry>('webAgentLmBridgeRegistry');

/**
 * Node-side registry of renderer {@link IWebAgentLmBridgeConnection}s keyed by
 * client id, mirroring `ByokLmBridgeRegistry`. Populated by the agent host's
 * connection lifecycle (one entry per connected renderer) and consumed by the
 * node web-agent provider to read the resolved web-agent LLM provider configs.
 *
 * **Single serving window, multiple connections.** Web-agent's LLM provider
 * config is a property of the user's profile (`chatLanguageModels.json`), so
 * every window that registers the handler exposes the same set. Both the main
 * workbench and the dedicated Agents app register it, so either can serve. The
 * registry therefore does NOT aggregate per-window configs; it surfaces the
 * configs from any one *serving* window (preferring one that actually has
 * providers) and lets consumers read them independently. A connection that
 * connects without pushing never pushes a snapshot and is treated as
 * non-serving and excluded. A connection becomes "serving" once it pushes its
 * first snapshot (even an empty one).
 *
 * **Push, not pull.** Each connection pushes its resolved config snapshot over
 * {@link IWebAgentLmBridgeConnection.onDidChangeConfigs}; the registry subscribes
 * on {@link register}, caches each snapshot, and fires {@link onDidChangeConfigs}
 * when the serving config set changes.
 */
export interface IWebAgentLmBridgeRegistry {
	readonly _serviceBrand: undefined;

	/** Register a renderer connection. Disposing the result removes it. */
	register(clientId: string, connection: IWebAgentLmBridgeConnection): IDisposable;

	/**
	 * The serving window's resolved web-agent provider configs, read synchronously
	 * from the cache. Use for fast reads driven by {@link onDidChangeConfigs}.
	 */
	getConfigs(): readonly IWebAgentLmProviderConfig[];

	/**
	 * Subscribe to changes in the set of registered connections or in the serving
	 * window's pushed configs. Disposing the result removes the listener.
	 */
	onDidChangeConfigs(listener: () => void): IDisposable;
}

/**
 * Per-connection registry entry. `configs` is `undefined` until the connection
 * pushes its first snapshot; a connection with defined `configs` is "serving".
 */
interface IConnectionEntry {
	readonly connection: IWebAgentLmBridgeConnection;
	configs: readonly IWebAgentLmProviderConfig[] | undefined;
	readonly store: DisposableStore;
}

export class WebAgentLmBridgeRegistry implements IWebAgentLmBridgeRegistry {

	declare readonly _serviceBrand: undefined;

	private readonly _entries = new Map<string, IConnectionEntry>();
	private readonly _changeListeners = new Set<() => void>();

	onDidChangeConfigs(listener: () => void): IDisposable {
		this._changeListeners.add(listener);
		return toDisposable(() => {
			this._changeListeners.delete(listener);
		});
	}

	private _notifyChanged(): void {
		for (const listener of [...this._changeListeners]) {
			listener();
		}
	}

	register(clientId: string, connection: IWebAgentLmBridgeConnection): IDisposable {
		this._entries.get(clientId)?.store.dispose();

		const store = new DisposableStore();
		const entry: IConnectionEntry = { connection, configs: undefined, store };
		this._entries.set(clientId, entry);

		// Cache each pushed snapshot; notify only when the serving config set changes.
		store.add(connection.onDidChangeConfigs(configs => {
			if (this._entries.get(clientId) !== entry) {
				return;
			}
			if (entry.configs === undefined || !configsEqual(entry.configs, configs)) {
				entry.configs = configs;
				this._notifyChanged();
			}
		}));

		// The connection set changed (a renderer connected).
		this._notifyChanged();

		return toDisposable(() => {
			if (this._entries.get(clientId) === entry) {
				this._entries.delete(clientId);
				store.dispose();
				this._notifyChanged();
			}
		});
	}

	getConfigs(): readonly IWebAgentLmProviderConfig[] {
		return this._servingEntry()?.configs ?? [];
	}

	/**
	 * A connection whose `configs` are defined (it pushed a snapshot), preferring
	 * one that pushed a non-empty list. All serving windows expose the same
	 * provider catalog (both the main workbench and the Agents app register the
	 * handler), so any populated one is equivalent — but a still-starting window
	 * that pushed empty first must not shadow a peer that already has providers.
	 * Falls back to a serving-but-empty window; non-serving windows are skipped.
	 */
	private _servingEntry(): IConnectionEntry | undefined {
		let emptyFallback: IConnectionEntry | undefined;
		for (const entry of this._entries.values()) {
			if (entry.configs === undefined) {
				continue;
			}
			if (entry.configs.length > 0) {
				return entry;
			}
			emptyFallback ??= entry;
		}
		return emptyFallback;
	}
}

/**
 * No-op {@link IWebAgentLmBridgeRegistry} for agent host entrypoints that do not
 * support a renderer bridge — e.g. the remote agent host or a standalone host
 * with no renderer to push web-agent provider configs. Consumers fall back to
 * the legacy `config.json` flow when {@link getConfigs} returns empty.
 */
export class NullWebAgentLmBridgeRegistry implements IWebAgentLmBridgeRegistry {

	declare readonly _serviceBrand: undefined;

	register(): IDisposable {
		return Disposable.None;
	}

	getConfigs(): readonly IWebAgentLmProviderConfig[] {
		return [];
	}

	onDidChangeConfigs(): IDisposable {
		return Disposable.None;
	}
}

function configsEqual(a: readonly IWebAgentLmProviderConfig[], b: readonly IWebAgentLmProviderConfig[]): boolean {
	if (a.length !== b.length) {
		return false;
	}
	for (let i = 0; i < a.length; i++) {
		if (a[i].id !== b[i].id || a[i].baseUrl !== b[i].baseUrl || a[i].wireFormat !== b[i].wireFormat || a[i].apiKey !== b[i].apiKey) {
			return false;
		}
		const aModels = a[i].models;
		const bModels = b[i].models;
		if (aModels.length !== bModels.length) {
			return false;
		}
		for (let j = 0; j < aModels.length; j++) {
			if (aModels[j].id !== bModels[j].id
				|| aModels[j].label !== bModels[j].label
				|| aModels[j].contextTokens !== bModels[j].contextTokens) {
				return false;
			}
		}
	}
	return true;
}

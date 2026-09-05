/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IWebAgentLmBridgeConnection, IWebAgentLmProviderConfig } from '../../common/agentHostWebAgentLm.js';
import { WebAgentLmBridgeRegistry } from '../../node/webAgentLmBridgeRegistry.js';

/**
 * Pins the behaviour of {@link WebAgentLmBridgeRegistry}: it caches the provider
 * config snapshots pushed by each connection, surfaces the current serving
 * window's configs, excludes connections that never push, and notifies listeners
 * on config/connection changes.
 */
suite('WebAgentLmBridgeRegistry', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * A scripted bridge connection whose config snapshot is pushed on demand via
	 * the returned `push`. A connection that never pushes stays non-serving.
	 */
	function pushable(): { connection: IWebAgentLmBridgeConnection; push: (configs: IWebAgentLmProviderConfig[]) => void } {
		const emitter = store.add(new Emitter<IWebAgentLmProviderConfig[]>());
		return {
			connection: {
				onDidChangeConfigs: emitter.event,
			},
			push: configs => emitter.fire(configs),
		};
	}

	function provider(id: string, modelIds: string[] = ['m1']): IWebAgentLmProviderConfig {
		return {
			id,
			baseUrl: 'https://api.example.test',
			wireFormat: 'openai_chat',
			apiKey: 'sk-test',
			models: modelIds.map(m => ({ id: m, label: m })),
		};
	}

	test('surfaces the serving window\'s configs; a non-serving window is excluded', () => {
		const registry = new WebAgentLmBridgeRegistry();
		const serving = pushable();
		const nonServing = pushable();
		const regServing = registry.register('editor', serving.connection);
		const regNonServing = registry.register('no-handler', nonServing.connection);

		serving.push([provider('acme', ['claude', 'gpt'])]);

		assert.deepStrictEqual(registry.getConfigs(), [provider('acme', ['claude', 'gpt'])]);

		regServing.dispose();
		regNonServing.dispose();
	});

	test('a window that pushes an empty list is still a valid serving target', () => {
		const registry = new WebAgentLmBridgeRegistry();
		const only = pushable();
		const reg = registry.register('client-only', only.connection);
		only.push([]);

		assert.deepStrictEqual(registry.getConfigs(), []);

		reg.dispose();
	});

	test('a window that pushed empty does not shadow a peer that has configs, even when it connected first', () => {
		const registry = new WebAgentLmBridgeRegistry();
		const empty = pushable();
		const withConfigs = pushable();
		const regEmpty = registry.register('agents', empty.connection);
		const regWithConfigs = registry.register('editor', withConfigs.connection);

		empty.push([]);
		withConfigs.push([provider('acme')]);

		assert.deepStrictEqual(registry.getConfigs(), [provider('acme')]);

		regEmpty.dispose();
		regWithConfigs.dispose();
	});

	test('unregistering the serving connection drops its configs and notifies listeners', () => {
		const registry = new WebAgentLmBridgeRegistry();
		let changes = 0;
		store.add(registry.onDidChangeConfigs(() => { changes++; }));

		const conn = pushable();
		const reg = registry.register('client-a', conn.connection);
		conn.push([provider('acme')]);
		assert.strictEqual(registry.getConfigs().length, 1);

		const changesBeforeDispose = changes;
		reg.dispose();

		assert.deepStrictEqual({
			configs: registry.getConfigs(),
			firedOnDispose: changes > changesBeforeDispose,
		}, {
			configs: [],
			firedOnDispose: true,
		});
	});

	test('caches and notifies when a connection pushes a new snapshot', () => {
		const registry = new WebAgentLmBridgeRegistry();
		const conn = pushable();
		const reg = registry.register('client-a', conn.connection);
		conn.push([]);
		assert.strictEqual(registry.getConfigs().length, 0);

		let changed = false;
		store.add(registry.onDidChangeConfigs(() => { changed = true; }));
		conn.push([provider('acme')]);

		assert.deepStrictEqual({ changed, configs: registry.getConfigs() }, {
			changed: true,
			configs: [provider('acme')],
		});

		reg.dispose();
	});

	test('does not notify when an identical snapshot is pushed', () => {
		const registry = new WebAgentLmBridgeRegistry();
		const conn = pushable();
		const reg = store.add(registry.register('client-a', conn.connection));
		conn.push([provider('acme', ['claude', 'gpt'])]);

		let changes = 0;
		store.add(registry.onDidChangeConfigs(() => { changes++; }));

		// Same content, same order — must not re-publish.
		conn.push([provider('acme', ['claude', 'gpt'])]);

		assert.deepStrictEqual({ changes, configs: registry.getConfigs() }, {
			changes: 0,
			configs: [provider('acme', ['claude', 'gpt'])],
		});

		reg.dispose();
	});

	test('notifies when a model\'s label or context window changes (drives node re-read)', () => {
		const registry = new WebAgentLmBridgeRegistry();
		const conn = pushable();
		const reg = store.add(registry.register('client-a', conn.connection));
		conn.push([provider('acme', ['claude'])]);

		let changes = 0;
		store.add(registry.onDidChangeConfigs(() => { changes++; }));

		const renamed: IWebAgentLmProviderConfig = {
			...provider('acme', ['claude']),
			models: [{ id: 'claude', label: 'Claude Renamed', contextTokens: 200_000 }],
		};
		conn.push([renamed]);

		assert.deepStrictEqual({ changes, configs: registry.getConfigs() }, {
			changes: 1,
			configs: [renamed],
		});

		reg.dispose();
	});
});

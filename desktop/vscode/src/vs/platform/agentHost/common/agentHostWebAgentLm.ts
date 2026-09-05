/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';
import { Event } from '../../../base/common/event.js';

/**
 * Serializable bridge contract between the node agent host (which spawns the
 * web-agent subprocess and injects its `WAW_LLM_*` env) and the renderer
 * (which owns web-agent's LLM provider configuration in `chatLanguageModels.json`
 * and the resolved `apiKey` in secret storage).
 *
 * Web-agent is built around a self-contained subprocess that calls its LLM
 * endpoint directly, so — unlike the Copilot/Codex BYOK path, which routes chat
 * through the renderer LM API — the node side needs the *resolved* provider
 * configuration (including the raw `apiKey`) to inject as env at spawn time.
 *
 * The renderer resolves the provider groups from
 * `ILanguageModelsConfigurationService` (the `chatLanguageModels.json` file,
 * vendor-specific groups) and decodes each secret's `${input:...}` placeholder
 * through `ISecretStorageService`. It pushes the resolved configs over this
 * bridge; the node caches them and serves them synchronously to the web-agent
 * provider.
 *
 * These shapes are deliberately wire-friendly (plain JSON, no `VSBuffer`,
 * `URI`, or `workbench/contrib/chat` types) so they survive both the local
 * utility-process IPC channel and any remote JSON-RPC transport.
 */

/** One resolved web-agent LLM provider group, ready to be injected as env. */
export interface IWebAgentLmProviderConfig {
	/**
	 * The provider group's identity. This is the group `name` from
	 * `chatLanguageModels.json` (the user-facing provider instance id). The node
	 * uses it to map a model back to its provider when building `WAW_LLM_*` env.
	 */
	readonly id: string;
	/** The endpoint base URL (e.g. `https://api.deepseek.com`). */
	readonly baseUrl: string;
	/** The wire format: `openai_chat` | `openai_responses` | `anthropic_messages` | `gemini_native`. */
	readonly wireFormat: string;
	/** The resolved API key (the `${input:...}` placeholder decoded). Absent when unset. */
	readonly apiKey?: string;
	/** The models belonging to this provider. */
	readonly models: readonly IWebAgentLmModelConfig[];
}

/** One resolved web-agent model within a provider group. */
export interface IWebAgentLmModelConfig {
	/** Provider-local model id (the `id` in `models` array). */
	readonly id: string;
	/** Display label. */
	readonly label: string;
	/** Maximum context window tokens, when known. */
	readonly contextTokens?: number;
}

export const IAgentHostWebAgentLmHandler = createDecorator<IAgentHostWebAgentLmHandler>('agentHostWebAgentLmHandler');

/**
 * Renderer-side handler that services {@link IWebAgentLmProviderConfig}-related
 * bridge traffic for the web-agent harness. Implemented in the workbench (where
 * `ILanguageModelsConfigurationService` and `ISecretStorageService` live) and
 * reached from the node agent host over the reverse bridge.
 */
export interface IAgentHostWebAgentLmHandler {
	readonly _serviceBrand: undefined;

	/**
	 * Fires when the renderer's web-agent provider configuration changes (e.g.
	 * the user edits a provider group or its model list), so the node re-reads
	 * the resolved configs. Optional: test fakes may omit it.
	 */
	readonly onDidChangeConfigs?: Event<void>;

	/**
	 * Enumerate the renderer's resolved web-agent provider configs (vendor-id
	 * groups from `chatLanguageModels.json`, with secrets decoded).
	 */
	listConfigs(): Promise<IWebAgentLmProviderConfig[]>;
}

/**
 * Node-side connection to a single renderer's {@link IAgentHostWebAgentLmHandler}.
 * The renderer pushes its current resolved config snapshot over
 * {@link onDidChangeConfigs}; `listConfigs` stays a pull round-trip for the
 * node to request on demand.
 */
export interface IWebAgentLmBridgeConnection {
	/** The renderer's current resolved web-agent provider configs. */
	readonly onDidChangeConfigs: Event<IWebAgentLmProviderConfig[]>;
}

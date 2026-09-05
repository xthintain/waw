/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { isString } from '../../../../../../base/common/types.js';
import {
	IAgentHostWebAgentLmHandler,
	IWebAgentLmModelConfig,
	IWebAgentLmProviderConfig,
} from '../../../../../../platform/agentHost/common/agentHostWebAgentLm.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../../platform/secrets/common/secrets.js';
import { ILanguageModelsConfigurationService } from '../../../common/languageModelsConfiguration.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';

/** The vendor id of web-agent's LLM provider group, matching the harness session type. */
const WEBAGENT_LM_VENDOR = 'agent-host-webagent';

/** Secret placeholder format (`${input:<secretKey>}`) as written into `chatLanguageModels.json`. */
const SECRET_INPUT_PREFIX = '${input:';

/**
 * Renderer-side {@link IAgentHostWebAgentLmHandler}. Resolves web-agent's LLM
 * provider groups from `chatLanguageModels.json` (via
 * {@link ILanguageModelsConfigurationService}), decodes each group's `apiKey`
 * secret placeholder (via {@link ISecretStorageService}), and exposes the
 * resolved configs to the node agent host over the reverse bridge.
 *
 * Web-agent is self-contained (its subprocess calls the LLM endpoint directly),
 * so — unlike the Copilot/Codex BYOK path — the resolution must happen here,
 * where both the config service and secret storage live, and the raw value
 * (with the placeholder decoded) is pushed to the node for env injection.
 */
export class AgentHostWebAgentLmHandler extends Disposable implements IAgentHostWebAgentLmHandler {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeConfigs = this._register(new Emitter<void>());
	/** Fires when the renderer's web-agent provider configs change. */
	readonly onDidChangeConfigs = this._onDidChangeConfigs.event;

	constructor(
		@ILanguageModelsConfigurationService private readonly _configurationService: ILanguageModelsConfigurationService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@ISecretStorageService private readonly _secretStorageService: ISecretStorageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		// Re-emit whenever the persisted provider groups change, so the node
		// re-reads the resolved configs.
		this._register(this._configurationService.onDidChangeLanguageModelGroups(() => {
			this._onDidChangeConfigs.fire();
		}));
		// Re-emit on LM model changes (enabled/hidden toggles can affect the
		// resolved model list), matching the BYOK handler's debounce pattern.
		this._register(Event.debounce(this._languageModelsService.onDidChangeLanguageModels, () => undefined, 500)(() => {
			this._onDidChangeConfigs.fire();
		}));
	}

	async listConfigs(): Promise<IWebAgentLmProviderConfig[]> {
		const groups = this._configurationService.getLanguageModelsProviderGroups().filter(g => g.vendor === WEBAGENT_LM_VENDOR);
		const configs: IWebAgentLmProviderConfig[] = [];

		for (const group of groups) {
			const config = await this._resolveGroup(group);
			if (config) {
				configs.push(config);
			}
		}

		return configs;
	}

	/**
	 * Resolve a provider group into an {@link IWebAgentLmProviderConfig},
	 * decoding the `apiKey` secret placeholder. Returns `undefined` when the
	 * group lacks a resolvable endpoint (e.g. partial/unconfigured).
	 */
	private async _resolveGroup(group: { readonly name: string; readonly vendor: string; [key: string]: unknown }): Promise<IWebAgentLmProviderConfig | undefined> {
		const baseUrl = typeof group.baseUrl === 'string' ? group.baseUrl : undefined;
		const wireFormat = typeof group.wireFormat === 'string' ? group.wireFormat : undefined;
		if (!baseUrl || !wireFormat) {
			return undefined;
		}

		// Decode the apiKey secret placeholder into the raw value.
		let apiKey: string | undefined;
		const rawApiKey = group.apiKey;
		if (isString(rawApiKey)) {
			apiKey = await this._decodeSecret(rawApiKey);
		}

		const models: IWebAgentLmModelConfig[] = [];
		const rawModels = Array.isArray(group.models) ? group.models : [];
		for (const model of rawModels) {
			if (model && typeof model === 'object' && typeof model.id === 'string') {
				models.push({
					id: model.id,
					label: typeof model.label === 'string' ? model.label : model.id,
					...(typeof model.contextTokens === 'number' ? { contextTokens: model.contextTokens } : {}),
				});
			}
		}

		return { id: group.name, baseUrl, wireFormat, ...(apiKey ? { apiKey } : {}), models };
	}

	/**
	 * Decode a `${input:<secretKey>}` placeholder into the secret value, or
	 * return the raw string when it is not a placeholder.
	 */
	private async _decodeSecret(value: string): Promise<string | undefined> {
		if (!value.startsWith(SECRET_INPUT_PREFIX) || !value.endsWith('}')) {
			return value;
		}
		const secretKey = value.substring(SECRET_INPUT_PREFIX.length, value.length - 1);
		try {
			return await this._secretStorageService.get(secretKey);
		} catch (err) {
			this._logService.warn(`[AgentHostWebAgentLmHandler] failed to resolve secret for web-agent provider: ${err instanceof Error ? err.message : String(err)}`);
			return undefined;
		}
	}
}

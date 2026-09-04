/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// WebAgentFileDataStore：UI 设置/模型视图的真实配置 store —— 读写 `~/.webagent/config.json`。
// 替代 WebAgentMockDataStore 后，视图（webAgentSettingsView/webAgentModelsView）所见即所存：
//   - 读：启动时异步 load 一次进内存（文件为权威），后续不再重读；
//   - 写：setSetting/setModelEnabled 改内存 + 防抖（~200ms）落盘；
//   - shellPolicy 在 UI 'ask'|'allow'|'deny' 与文件 'ask'|'allowCustomCwd'|'whitelist' 间映射；
//   - models 按 providerId 聚合成 WebAgentModelProvider[]（provider 层 enabled = 任一模型启用）。
// 文件读写经 IFileService（browser/desktop 通用），不直接依赖 node fs。
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IUserDataProfilesService } from '../../../../platform/userDataProfile/common/userDataProfile.js';
import {
	configShellPolicyToUi,
	defaultWebAgentConfig,
	uiShellPolicyToConfig,
	type WebAgentConfigFile,
} from '../../../../platform/webAgent/common/webAgentConfigTypes.js';
import type { IWebAgentDataStore, WebAgentModel, WebAgentModelProvider, WebAgentSettings } from './webAgentData.js';

/** 防抖写盘延迟（ms）。改配置后短暂停留即落盘。 */
const SAVE_DEBOUNCE_MS = 200;

/**
 * 构造配置文件 URI（`{userDataPath}/webagent/config.json`）。
 * workbench 侧用 IUserDataProfilesService.defaultProfile.location 定位 userData 目录：
 * 与 agent-host node 侧（webAgentConfig.ts，读 INativeEnvironmentService.userDataPath）指向
 * 同一磁盘路径（默认 profile 下二者均为 `.../Code/User`），实现「三端同配置」。
 * web/sandbox 无 profile 时回退 undefined（仅存内存，不落盘）。
 */
function resolveConfigResource(profilesService: IUserDataProfilesService): URI | undefined {
	try {
		return URI.joinPath(profilesService.defaultProfile.location, 'webagent', 'config.json');
	} catch {
		return undefined;
	}
}

/** UI 视图期望的模型枚举：配置 model.model 作为 UI id，label 作为名字。 */
function uiModelsFromConfig(config: WebAgentConfigFile): WebAgentModelProvider[] {
	const enabledByModel = new Map<string, boolean>();
	for (const m of config.models) {
		enabledByModel.set(m.model, m.isEnabled !== false);
	}
	const groups = new Map<string, WebAgentModel[]>();
	for (const m of config.models) {
		const provider = config.providers.find(p => p.id === m.providerId);
		const id = m.model;
		const existing = groups.get(m.providerId) ?? [];
		existing.push({
			id,
			name: m.label,
			description: provider?.name,
			contextWindow: m.contextTokens,
			enabled: enabledByModel.get(id) ?? false,
		});
		groups.set(m.providerId, existing);
	}
	const providers: WebAgentModelProvider[] = [];
	for (const p of config.providers) {
		providers.push({
			id: p.id,
			name: p.name,
			description: `Provider: ${p.name}`,
			enabled: (groups.get(p.id) ?? []).some(m => m.enabled),
			models: groups.get(p.id) ?? [],
		});
	}
	return providers;
}

/** 取配置中指定行的内部模型 id（model.model → model.id），用于 defaultModelId 保存。 */
function configModelIdByUiId(config: WebAgentConfigFile, uiId: string): string | undefined {
	return config.models.find(m => m.model === uiId)?.id;
}

export class WebAgentFileDataStore extends Disposable implements IWebAgentDataStore {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private _config: WebAgentConfigFile;
	private _settings: WebAgentSettings;
	private readonly configUri: URI | undefined;
	private saveTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		@IUserDataProfilesService userDataProfilesService: IUserDataProfilesService,
		@IFileService private readonly fileService: IFileService,
	) {
		super();
		this.configUri = resolveConfigResource(userDataProfilesService);
		this._config = defaultWebAgentConfig();
		this._settings = this.configToSettings(this._config);
		void this.load();
	}

	private configToSettings(config: WebAgentConfigFile): WebAgentSettings {
		const defaultModelId = config.defaultModelId;
		const defaultModel = config.models.find(m => m.id === defaultModelId)?.model ?? config.models[0]?.model ?? '';
		return {
			workdir: config.settings.workspaceRoot ?? '',
			shellPolicy: configShellPolicyToUi(config.settings.shellPolicy),
			defaultModel,
			autoApproveTools: config.autoApproveTools,
		};
	}

	private async load(): Promise<void> {
		try {
			if (this.configUri && await this.fileService.exists(this.configUri)) {
				const content = await this.fileService.readFile(this.configUri);
				const parsed = JSON.parse(content.value.toString()) as Partial<WebAgentConfigFile>;
				this._config = {
					...defaultWebAgentConfig(),
					...parsed,
					settings: { ...defaultWebAgentConfig().settings, ...(parsed.settings ?? {}) },
					providers: parsed.providers && parsed.providers.length > 0 ? parsed.providers : defaultWebAgentConfig().providers,
					models: parsed.models && parsed.models.length > 0 ? parsed.models : defaultWebAgentConfig().models,
				};
			} else if (this.configUri) {
				// 首启写默认模板
				await this.saveNow(defaultWebAgentConfig());
			}
			this._settings = this.configToSettings(this._config);
		} catch {
			// 读失败/损坏：保留默认模板（内存），可继续用；下次写会重建文件。
		}
	}

	get settings(): WebAgentSettings {
		return this._settings;
	}

	getSetting<T>(key: string): T | undefined {
		return (this._settings as unknown as Record<string, unknown>)[key] as T | undefined;
	}

	async setSetting(key: string, value: unknown): Promise<void> {
		(this._settings as unknown as Record<string, unknown>)[key] = value;
		this.applySettingsToConfig();
		this.scheduleSave();
		this._onDidChange.fire();
	}

	/** 把 UI settings 写回 config 结构（含 shellPolicy 映射与 defaultModelId 解析）。 */
	private applySettingsToConfig(): void {
		this._config.settings.workspaceRoot = this._settings.workdir;
		this._config.settings.shellPolicy = uiShellPolicyToConfig(this._settings.shellPolicy);
		this._config.autoApproveTools = this._settings.autoApproveTools;
		const uiModelId = configModelIdByUiId(this._config, this._settings.defaultModel);
		if (uiModelId) {
			this._config.defaultModelId = uiModelId;
		}
	}

	get models(): readonly WebAgentModelProvider[] {
		return uiModelsFromConfig(this._config);
	}

	async setModelEnabled(id: string, enabled: boolean): Promise<void> {
		// id = config.model.model（UI 侧 id 即 model 名）
		const model = this._config.models.find(m => m.model === id);
		if (model) {
			model.isEnabled = enabled;
			this.scheduleSave();
			this._onDidChange.fire();
		}
	}

	private scheduleSave(): void {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
		}
		this.saveTimer = setTimeout(() => void this.saveNow(this._config), SAVE_DEBOUNCE_MS);
	}

	private async saveNow(config: WebAgentConfigFile): Promise<void> {
		if (!this.configUri) {
			return;
		}
		try {
			await this.fileService.writeFile(
				this.configUri,
				VSBuffer.fromString(`${JSON.stringify(config, null, 2)}\n`),
			);
		} catch {
			// 写盘失败不下发错误（UI 已乐观更新）；日志层可见。
		}
	}

	/** 供测试：立即 flush 待写盘的内容。 */
	async flush(): Promise<void> {
		if (!this.configUri) {
			return;
		}
		try {
			await this.saveNow(this._config);
		} catch {
			// ignore
		}
	}
}

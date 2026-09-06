/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// WebAgentFileDataStore：UI 设置/模型视图的真实配置 store —— 读写 `{userDataPath}/webagent/config.json`。
// 视图（webAgentSettingsView/webAgentModelsView）所见即所存：
//   - 读：启动时异步 load 一次进内存（文件为权威），后续不再重读；
//   - 写：setSetting / provider·model CRUD 改内存 + 防抖（~200ms）落盘；
//   - shellPolicy 在 UI 'ask'|'allow'|'deny' 与文件 'ask'|'allowCustomCwd'|'whitelist' 间映射；
//   - models 按 providerId 聚合成 WebAgentModelProvider[]（provider 层 enabled = 任一模型启用）；
//   - defaultModelId 由 Models 面板「单选激活」写回，node 侧据此注入 WAW_LLM_* env。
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
	type WebAgentModelConfig,
	type WebAgentProviderConfig,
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

/** UI 视图期望的模型枚举：内部 id 作 UI id（与 defaultModelId 同语义），label 作名字。 */
function uiModelsFromConfig(config: WebAgentConfigFile): WebAgentModelProvider[] {
	const providers: WebAgentModelProvider[] = [];
	for (const p of config.providers) {
		const models: WebAgentModel[] = config.models
			.filter(m => m.providerId === p.id)
			.map(m => ({
				id: m.id,
				modelId: m.model,
				name: m.label,
				description: p.name,
				contextWindow: m.contextTokens,
				enabled: m.isEnabled !== false,
				isDefault: m.id === config.defaultModelId,
			}));
		providers.push({
			id: p.id,
			name: p.name,
			description: `Provider: ${p.name}`,
			enabled: models.some(m => m.enabled),
			baseUrl: p.baseUrl,
			wireFormat: p.wireFormat,
			hasApiKey: p.apiKey.trim().length > 0,
			...(typeof p.temperature === 'number' ? { temperature: p.temperature } : {}),
			models,
		});
	}
	return providers;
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
		return {
			workdir: config.settings.workspaceRoot ?? '',
			shellPolicy: configShellPolicyToUi(config.settings.shellPolicy),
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

	/** 把 UI settings 写回 config 结构（含 shellPolicy 映射）。 */
	private applySettingsToConfig(): void {
		this._config.settings.workspaceRoot = this._settings.workdir;
		this._config.settings.shellPolicy = uiShellPolicyToConfig(this._settings.shellPolicy);
		this._config.autoApproveTools = this._settings.autoApproveTools;
	}

	get models(): readonly WebAgentModelProvider[] {
		return uiModelsFromConfig(this._config);
	}

	get defaultModelId(): string | undefined {
		return this._config.defaultModelId;
	}

	/** 启停某模型：写 config.models[].isEnabled。 */
	async setModelEnabled(id: string, enabled: boolean): Promise<void> {
		const model = this._config.models.find(m => m.id === id);
		if (!model) {
			return;
		}
		model.isEnabled = enabled;
		this.scheduleSave();
		this._onDidChange.fire();
	}

	/** 新增 provider。id 缺失时生成唯一 id。 */
	async addProvider(config: WebAgentProviderConfig): Promise<void> {
		this._config.providers.push({ ...config, id: config.id?.trim() || this.uniqueId('p') });
		this.scheduleSave();
		this._onDidChange.fire();
	}

	async updateProvider(id: string, patch: Partial<WebAgentProviderConfig>): Promise<void> {
		const provider = this._config.providers.find(p => p.id === id);
		if (!provider) {
			return;
		}
		Object.assign(provider, patch, { id });
		this.scheduleSave();
		this._onDidChange.fire();
	}

	/** 删除 provider 及其下所有模型；defaultModelId 失效时修复。 */
	async removeProvider(id: string): Promise<void> {
		this._config.providers = this._config.providers.filter(p => p.id !== id);
		this._config.models = this._config.models.filter(m => m.providerId !== id);
		this.repairDefaultModel();
		this.scheduleSave();
		this._onDidChange.fire();
	}

	/** 新增模型。id 缺失时生成唯一 id；providerId 必须指向已存在 provider。 */
	async addModel(config: WebAgentModelConfig): Promise<void> {
		if (!this._config.providers.some(p => p.id === config.providerId)) {
			return;
		}
		this._config.models.push({ ...config, id: config.id?.trim() || this.uniqueId('m') });
		this.scheduleSave();
		this._onDidChange.fire();
	}

	async updateModel(id: string, patch: Partial<WebAgentModelConfig>): Promise<void> {
		const model = this._config.models.find(m => m.id === id);
		if (!model) {
			return;
		}
		Object.assign(model, patch, { id });
		this.scheduleSave();
		this._onDidChange.fire();
	}

	/** 删除模型；若为默认模型则修复 defaultModelId。 */
	async removeModel(id: string): Promise<void> {
		this._config.models = this._config.models.filter(m => m.id !== id);
		this.repairDefaultModel();
		this.scheduleSave();
		this._onDidChange.fire();
	}

	/** 单选激活默认模型：写 defaultModelId（必须是某已存在模型的 id）。 */
	async setDefaultModel(id: string): Promise<void> {
		if (!this._config.models.some(m => m.id === id)) {
			return;
		}
		this._config.defaultModelId = id;
		this.scheduleSave();
		this._onDidChange.fire();
	}

	/** 确保 defaultModelId 指向存在的模型；否则回退剩余首个（可有）模型 id。 */
	private repairDefaultModel(): void {
		const first = this._config.models[0];
		if (!this._config.models.some(m => m.id === this._config.defaultModelId)) {
			this._config.defaultModelId = first?.id ?? this._config.defaultModelId;
		}
	}

	/** 生成唯一 id（provider 'pN' / model 'mN'，避开已有）。 */
	private uniqueId(prefix: string): string {
		let n = this._config.providers.length + this._config.models.length + 1;
		let candidate = `${prefix}${n}`;
		const taken = new Set<string>([
			...this._config.providers.map(p => p.id),
			...this._config.models.map(m => m.id),
		]);
		while (taken.has(candidate)) {
			candidate = `${prefix}${++n}`;
		}
		return candidate;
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

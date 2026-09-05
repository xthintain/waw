/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// web-agent 配置文件（`{userDataPath}/webagent/config.json`）在 node 侧的 IO 读写 +
// active provider → spawn env 映射。类型/默认值/UI 映射在 common/webAgentConfigTypes.ts
// （workbench 侧 UI store 复用）；本文件只负责 fs（fs node-only）与 env 折算。
// 三端共享同一份文件：
//   - UI 设置视图（WebAgentFileDataStore）用 IUserDataProfilesService.defaultProfile.location
//     定位同一路径读写；
//   - 本文件（agent-host node 侧）从它读 → 折成 WAW_LLM_* env 交给子进程；
//   - 子进程 stdin-server 吃 WAW_LLM_* 构造真实 LLM（无 apiKey 降级 StubLlm）。
// 子进程 env 在 spawn 时冻结——改配置后新开对话/重启 Code 才生效（与 webAgentProcess 惰性
// spawn 对齐）。
import * as os from 'os';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from '../../../base/common/path.js';
import type { INativeEnvironmentService } from '../../environment/common/environment.js';
import {
	defaultWebAgentConfig,
	WEBAGENT_CONFIG_FILENAME,
	type WebAgentConfigFile,
	type WebAgentLlmEnv,
} from '../common/webAgentConfigTypes.js';
import type { IWebAgentLmProviderConfig } from '../../agentHost/common/agentHostWebAgentLm.js';

export { defaultWebAgentConfig, WEBAGENT_CONFIG_FILENAME };

/**
 * 配置文件路径：`{userDataPath}/webagent/config.json`。
 * 必须与 workbench UI 侧（WebAgentFileDataStore 的 resolveConfigResource）用同一 userDataPath，
 * 以保证两进程读写的确是同一磁盘文件。environmentService 缺失时回退
 * `{os.homedir()}/.webagent/config.json`（兜底；与 webAgentProviderConfiguration 提示一致）。
 */
export function webAgentConfigPath(environmentService?: INativeEnvironmentService): string {
	if (environmentService?.userDataPath) {
		return join(environmentService.userDataPath, 'webagent', WEBAGENT_CONFIG_FILENAME);
	}
	return join(os.homedir(), '.webagent', WEBAGENT_CONFIG_FILENAME);
}

function readJsonFile<T>(file: string): T | undefined {
	try {
		const raw = readFileSync(file, 'utf8');
		const parsed = JSON.parse(raw) as unknown;
		return (parsed ?? undefined) as T | undefined;
	} catch {
		return undefined;
	}
}

/**
 * 读配置文件。文件缺失或损坏 → 返回默认模板并重建文件（一次性落盘）。
 * 文件存在但缺少新字段（旧版本升级）→ 用默认字段补齐。空数组视为缺省（回默认）。
 */
export function loadWebAgentConfig(file?: string): WebAgentConfigFile {
	const resolved = file ?? webAgentConfigPath();
	const defaults = defaultWebAgentConfig();
	const existing = readJsonFile<Partial<WebAgentConfigFile>>(resolved);
	if (!existing) {
		mkdirSync(dirname(resolved), { recursive: true });
		writeFileSync(resolved, `${JSON.stringify(defaults, null, 2)}\n`, 'utf8');
		return defaults;
	}
	const config: WebAgentConfigFile = {
		version: existing.version ?? defaults.version,
		defaultModelId: existing.defaultModelId ?? defaults.defaultModelId,
		autoApproveTools: existing.autoApproveTools ?? defaults.autoApproveTools,
		settings: {
			workspaceRoot: existing.settings?.workspaceRoot ?? defaults.settings.workspaceRoot,
			shellPolicy: existing.settings?.shellPolicy ?? defaults.settings.shellPolicy,
		},
		providers:
			existing.providers && existing.providers.length > 0 ? existing.providers : defaults.providers,
		models: existing.models && existing.models.length > 0 ? existing.models : defaults.models,
	};
	return config;
}

/**
 * 写回 config 的 defaultModelId（node 侧 fs 直写，供 agent-host 的 WebAgent.changeModel 用）。
 * 面板选中模型 → 落盘 → 新一轮 spawn 以新默认模型注入 env（冻结语义，新开对话/重启生效）。
 * modelId 必须是 config 里某 model 的内部 id（与 UI 存 defaultModelId 同语义）；不合法 id 不写。
 */
export function setWebAgentDefaultModel(file: string, modelId: string): void {
	const config = loadWebAgentConfig(file);
	const target = config.models.find((m) => m.id === modelId);
	if (!target) {
		return;
	}
	config.defaultModelId = modelId;
	try {
		writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
	} catch {
		// 写盘失败不发错误——UI 已乐观更新，日志层可见；下次 spawn 仍用旧默认模型。
	}
}

/**
 * 把配置折成 active provider 的 WAW_LLM_* env。
 * 传入 modelId 时按指定模型折算（Chat 面板选中模型 → changeModel 写回 defaultModelId 后，
 * 新一轮 spawn 即以新默认模型注入）；未传时按 defaultModelId → models[0] 回退。
 * 只下发单份配置（baseUrl/apiKey/model/wireFormat/temperature），避免把整本 providers/apiKeys
 * 灌进 env；无 provider/无模型时返回 undefined（沿用默认 env，子进程无 key 降级 StubLlm）。
 */
export function toWebAgentLlmEnv(
	config: WebAgentConfigFile,
	modelId?: string,
): WebAgentLlmEnv | undefined {
	const model =
		config.models.find((m) => m.id === (modelId ?? config.defaultModelId)) ?? config.models[0];
	if (!model) {
		return undefined;
	}
	const provider = config.providers.find((p) => p.id === model.providerId);
	if (!provider) {
		return undefined;
	}
	const temperature =
		typeof provider.temperature === 'number' && Number.isFinite(provider.temperature)
			? String(provider.temperature)
			: String(0.7);
	return {
		apiKey: provider.apiKey.trim(),
		baseUrl: provider.baseUrl.trim(),
		model: model.model,
		wireFormat: provider.wireFormat,
		temperature,
	};
}

/**
 * 从 renderer 桥推来的已解析 LLM provider configs 折成 active provider 的 WAW_LLM_* env。
 * 当无任何 provider config（未在原生 Add Models 配置）时返回 undefined，调用方回退
 * {@link toWebAgentLlmEnv}（读 config.json 兼容旧流）。
 */
export function toWebAgentLlmEnvFromConfigs(
	configs: readonly IWebAgentLmProviderConfig[],
	modelId?: string,
): WebAgentLlmEnv | undefined {
	// 选择目标模型所属的 provider。modelId 命中某 config 的 model 时用该 provider，
	// 否则回退第一个含模型的 provider（首个模型作为默认）。
	const target = configs.find(c => c.models.some(m => m.id === modelId));
	const provider = target ?? configs.find(c => c.models.length > 0);
	if (!provider || provider.models.length === 0) {
		return undefined;
	}
	const model = provider.models.find(m => m.id === modelId) ?? provider.models[0];
	return {
		apiKey: provider.apiKey?.trim() ?? '',
		baseUrl: provider.baseUrl.trim(),
		model: model.id,
		wireFormat: provider.wireFormat,
		temperature: String(0.7),
	};
}

/** env 对象的 WAW_LLM_* / WAW_SHELL_* 注入（不改宿主 env，只给子进程 spawn 用）。 */
export function buildWebAgentChildEnv(
	environmentService?: INativeEnvironmentService,
	extra?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	const childEnv = { ...process.env };
	const config = loadWebAgentConfig(webAgentConfigPath(environmentService));
	const llm = toWebAgentLlmEnv(config);
	if (llm) {
		Object.assign(childEnv, {
			WAW_LLM_API_KEY: llm.apiKey,
			WAW_LLM_BASE_URL: llm.baseUrl,
			WAW_LLM_MODEL: llm.model,
			WAW_LLM_WIRE_FORMAT: llm.wireFormat,
			WAW_LLM_TEMPERATURE: llm.temperature,
		});
	}
	// shell 策略门：config.settings.shellPolicy + workspaceRoot → WAW_SHELL_* env，
	// 子进程 cli/shell-policy.ts 据此构造 shell::exec 网关（黑名单拦截 / cwd 落根 / deny）。
	childEnv.WAW_SHELL_POLICY = config.settings.shellPolicy ?? 'ask';
	const workspaceRoot = config.settings.workspaceRoot?.trim();
	if (workspaceRoot) {
		childEnv.WAW_WS_ROOT = workspaceRoot;
	}
	if (extra) {
		Object.assign(childEnv, extra);
	}
	return childEnv;
}

/**
 * 用 renderer 桥送来的已解析 LLM configs 构建子进程 env。无 configs 时回退
 * {@link buildWebAgentChildEnv}（读 config.json 的兼容旧流）。shell/工作区设置仍读 config.json。
 */
export function buildWebAgentChildEnvFromConfigs(
	configs: readonly IWebAgentLmProviderConfig[],
	environmentService?: INativeEnvironmentService,
	extra?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	const childEnv = { ...process.env };
	const config = loadWebAgentConfig(webAgentConfigPath(environmentService));
	const llm = toWebAgentLlmEnvFromConfigs(configs);
	if (llm) {
		Object.assign(childEnv, {
			WAW_LLM_API_KEY: llm.apiKey,
			WAW_LLM_BASE_URL: llm.baseUrl,
			WAW_LLM_MODEL: llm.model,
			WAW_LLM_WIRE_FORMAT: llm.wireFormat,
			WAW_LLM_TEMPERATURE: llm.temperature,
		});
	} else {
		// 无原生 LLM configs → 回退 config.json 旧流。
		const legacy = toWebAgentLlmEnv(config);
		if (legacy) {
			Object.assign(childEnv, {
				WAW_LLM_API_KEY: legacy.apiKey,
				WAW_LLM_BASE_URL: legacy.baseUrl,
				WAW_LLM_MODEL: legacy.model,
				WAW_LLM_WIRE_FORMAT: legacy.wireFormat,
				WAW_LLM_TEMPERATURE: legacy.temperature,
			});
		}
	}
	childEnv.WAW_SHELL_POLICY = config.settings.shellPolicy ?? 'ask';
	const workspaceRoot = config.settings.workspaceRoot?.trim();
	if (workspaceRoot) {
		childEnv.WAW_WS_ROOT = workspaceRoot;
	}
	if (extra) {
		Object.assign(childEnv, extra);
	}
	return childEnv;
}

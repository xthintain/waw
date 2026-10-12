/**
 * 桌面后端的插件缝。
 * 现在各能力已经拆成 @desktop/* 包；以后新插件实现这些接口，挂到 host，而不是往包内部加文件。
 */

export interface DesktopModule {
  readonly id: string
}

export interface ToolRegistryPort {
  register(id: string, definition: unknown, handler: unknown): void
}

/** 工具包，或以后的工具插件。 */
export interface ToolContributor extends DesktopModule {
  contribute(registry: ToolRegistryPort): void
}

/** 插件宿主：查找、装载、停用。plugin 包是第一份实现。 */
export interface PluginHost extends DesktopModule {
  search(query: string): Promise<readonly string[]>
  load(id: string): Promise<void>
  unload(id: string): Promise<void>
}

/** 模型供应商兼容层。llm-compat 包是第一份实现。 */
export interface LlmCompat extends DesktopModule {
  readonly providerIds: readonly string[]
}

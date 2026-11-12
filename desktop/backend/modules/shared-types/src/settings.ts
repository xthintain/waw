// 服务端设置契约（shell 策略 / 工作区设置）。

export interface ShellPolicySettings {
  /** glob 规则，如 `git *`；非空时命令必须命中至少一条 */
  whitelist: string[]
  /** glob 规则，如 `sudo *`、`rm -rf *`；命中即拒绝 */
  blacklist: string[]
  /** false：强制 cwd=workspaceRoot；true：允许子目录但仍须落在根内 */
  allowCustomCwd: boolean
}

/** Shell 代理设置：url 非空时，shell::exec 等命令自动注入 HTTP(S)_PROXY 等环境变量走代理。 */
export interface ShellProxySettings {
  /** 代理地址，如 http://127.0.0.1:7890；传空字符串/缺省表示不使用代理 */
  url?: string
  /** 不走代理的主机，逗号分隔，如 localhost,127.0.0.1 */
  noProxy?: string
}

/** 全局工作区设置（agent-service 单例） */
export interface WorkspaceSettings {
  workspaceRoot: string
  shell: ShellPolicySettings
  /** shell 代理（可选；url 为空即关闭） */
  shellProxy?: ShellProxySettings
  updatedAt: string
}

export interface UpdateWorkspaceSettingsRequest {
  workspaceRoot?: string
  shell?: Partial<ShellPolicySettings>
  shellProxy?: Partial<ShellProxySettings>
}

// —— 工作流（ComfyUI API format 对齐）——

/** 边引用：[源节点 ID, 输出槽位] */

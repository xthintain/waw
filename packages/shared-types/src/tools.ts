// 工具定义与调用结果契约。

export interface ToolDefinition {
  name: string
  description?: string
  inputSchema: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: string[]
  }
  source?: 'builtin' | 'mcp' | 'skill' | 'plugin'
  /** 所属 Hub 条目 id */
  pluginId?: string
  pluginName?: string
  /** 内置工具族系（workflow/fs/shell/sandbox/plugin/tool/web/session/workspace/cmd/misc/code/ui）；非内置工具缺省 */
  category?: string
  /** 内置工具使用规范（自动注入 system prompt 帮助段）；未填则不生成独立帮助条目 */
  usage?: string
  /**
   * 该工具的效果属于哪台机器：`workspace` = 会话工作区所在机器（远端绑定时
   * 必须经 remote agent 执行，不能在本机回落）；缺省 `host`。
   */
  scope?: 'host' | 'workspace'
  /**
   * `scope: 'workspace'` 且由工具自己的 handler 完成远端路由（shell 策略/审批、
   * 委托 shell 的任务、spec 文件 IO）；内核路由器不拦截该调用。
   */
  remoteHandler?: true
}

/** 工具目录条目（GET /tools/catalog）：前端按此建字典，避免硬编码工具名/分类。 */
export interface ToolCatalogEntry {
  name: string
  /** 展示名：`cmd::` 前缀已裁剪（最后一节向前） */
  displayName: string
  /** 族系（workflow/fs/shell/sandbox/plugin/tool/web/session/workspace/cmd/misc） */
  category?: string
  description?: string
  /** 是否内置 */
  source?: 'builtin' | 'mcp' | 'skill' | 'plugin'
}

export interface CallToolResult {
  content: Array<{ type: 'text'; text: string } | { type: 'json'; json: unknown }>
  isError?: boolean
  /** 工具执行后 hook 报告：始终给 UI；inject=true 的才会追加进 content 给模型 */
  hooks?: ToolHookReport[]
}

/** 内置 post-tool hook 在聊天工具卡上的展示项。 */
export interface ToolHookReport {
  pluginId: string
  name: string
  status: 'pass' | 'fail' | 'skip'
  /** 是否已按 hookBlock 注入模型上下文 */
  inject: boolean
  summary: string
  /** 完整检查正文，仅供 UI；不自动写入模型上下文 */
  detail?: string
}

/** LLM wire 协议（对齐 @waw/llm-compat / cc-switch apiFormat） */

import type { BuiltinToolEntry, ToolCategoryMeta } from './types'

/**
 * 展示元数据（summary/HITL），不是接线真相。
 * 运行时目录以 TUI host `GET /tools`（desktop 模式全量注册）为准。
 */
export const TOOL_CATEGORY_ORDER = [
  'fs',
  'shell',
  'web',
  'code',
  'workspace',
  'session',
  'cmd',
  'workflow',
  'plugin',
  'tool',
  'sandbox',
  'memory',
  'llm',
  'bdy',
  'browser',
  'ui',
  'misc',
] as const

export const TOOL_CATEGORY_META: Record<string, ToolCategoryMeta> = {
  fs: { id: 'fs', label: '文件系统' },
  shell: { id: 'shell', label: 'Shell' },
  web: { id: 'web', label: '网络' },
  code: { id: 'code', label: '代码分析' },
  workspace: { id: 'workspace', label: '工作区' },
  session: { id: 'session', label: '会话' },
  cmd: { id: 'cmd', label: '命令/计划' },
  workflow: { id: 'workflow', label: '工作流' },
  plugin: { id: 'plugin', label: '插件 Hub' },
  tool: { id: 'tool', label: '扩展工具' },
  sandbox: { id: 'sandbox', label: '沙箱' },
  memory: { id: 'memory', label: '记忆图谱' },
  llm: { id: 'llm', label: '模型' },
  bdy: { id: 'bdy', label: '百度网盘' },
  browser: { id: 'browser', label: '浏览器' },
  ui: { id: 'ui', label: '界面' },
  misc: { id: 'misc', label: '杂项' },
}

export const BUILTIN_TOOLS: BuiltinToolEntry[] = [
  {
    name: 'fs::read_file',
    displayName: 'fs::read_file',
    category: 'fs',
    summary: '读取工作区文件',
    description:
      '读取工作区内文件全文。会话绑定远程目标时走远端 RPC，否则本机（可多 root）。相对路径相对 primary 根。',
  },
  {
    name: 'fs::stat_path',
    displayName: 'fs::stat_path',
    category: 'fs',
    summary: '查看路径元数据（size/isDir 等）',
    description:
      '对工作区内路径做 stat（size/isDir/mode/modTime）。远程会话走远端 RPC，否则本机（可多 root）。',
  },
  {
    name: 'fs::write_file',
    displayName: 'fs::write_file',
    category: 'fs',
    summary: '写入工作区文件',
    description:
      '写入工作区内文件（默认创建父目录）。会话绑定远程目标时走远端 RPC，否则本机（可多 root）。',
  },
  {
    name: 'fs::list_dir',
    displayName: 'fs::list_dir',
    category: 'fs',
    summary: '列出目录条目',
    description: '列出工作区内目录条目（name/isDir/size/mtime）。远程会话走远端 RPC list_dir。',
  },
  {
    name: 'fs::mkdir',
    displayName: 'fs::mkdir',
    category: 'fs',
    summary: '创建目录',
    description: '在工作区内创建目录（含父目录）。远程会话走远端 RPC mkdir。',
  },
  {
    name: 'fs::remove',
    displayName: 'fs::remove',
    category: 'fs',
    summary: '删除文件或目录',
    description:
      '删除工作区内文件或目录。目录默认须为空；recursive=true 时递归删除。远程走 RPC remove。',
  },
  {
    name: 'fs::move',
    displayName: 'fs::move',
    category: 'fs',
    summary: '移动/重命名',
    description: '在工作区内移动或重命名文件/目录。远程会话走远端 RPC move。',
  },
  {
    name: 'shell::disable',
    displayName: 'shell::disable',
    category: 'shell',
    summary: '会话级临时禁用工具',
    description:
      '临时禁用本会话 tools 广告中的工具（仍注册但不出现在 tools[]，调用会失败）。禁用 workspace::read_image 时用户发图不再 OCR，改为直送聊天模型。不可禁用 register_tool/disable_tools/enable_tools/human_input 等元工具。',
  },
  {
    name: 'shell::enable',
    displayName: 'shell::enable',
    category: 'shell',
    summary: '重新启用已禁用工具',
    description:
      '重新启用此前 disable_tools 禁用的工具。传 names 或 name；空则启用全部已禁用项。启用 read_image 后用户发图恢复自动 OCR。',
  },
  {
    name: 'shell::exec',
    displayName: 'shell::exec',
    category: 'shell',
    summary: '在工作区执行 shell',
    description:
      '在工作区默认 cwd 下执行 shell（远端会话则走远端）。名单为空时直接执行；只有你写进黑名单的命令才需要审批。已设置 shell 代理时自动注入 HTTP(S)_PROXY。',
    hitl: 'shell_approval',
  },
  {
    name: 'shell::list',
    displayName: 'shell::list',
    category: 'shell',
    summary: '列出本轮工具广告状态',
    description: '列出本轮工具广告状态：enabled / disabled / advertised 扩展工具。',
  },
  {
    name: 'shell::register',
    displayName: 'shell::register',
    category: 'shell',
    summary: '注册临时 shell 模板扩展工具',
    description:
      '向本进程注册一个临时扩展工具（本轮自动 load）。实现仅为 shell 模板：commandTemplate 中用 {{arg}} 插值。不可覆盖内置工具名。',
  },
  {
    name: 'shell::set_proxy',
    displayName: 'shell::set_proxy',
    category: 'shell',
    summary: '设置/清除工作区级 shell 代理',
    description:
      '设置/清除工作区级 shell 代理。传 url 后所有 shell::exec / shell::register 命令自动注入 HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY 环境变量走代理；传空 url 或省略 url 即清除代理。',
  },
  {
    name: 'web::fetch',
    displayName: 'web::fetch',
    category: 'web',
    summary: 'HTTP GET 拉取网页/API 文本',
    description: 'GET 请求一个 URL，返回 HTTP 状态码与响应体文本（截断到 2000 字符）',
  },
  {
    name: 'web::search',
    displayName: 'web::search',
    category: 'web',
    summary: '经 searxng 联网搜索',
    description:
      '联网搜索（经本地 searxng 元搜索引擎）。返回结构化结果（标题/URL/摘要）。用于查询外部信息、调研规范/文档、获取最新资料。',
  },
  {
    name: 'code::map',
    displayName: 'code::map',
    category: 'code',
    summary: '本地 codemap：结构/依赖/影响面',
    description:
      'Map the current workspace with the local codemap CLI: directory tree, import/dependency flow, who-imports-a-file, or git diff vs a ref. Read-only. Prefer this over shell::exec for structure questions.',
  },
  {
    name: 'code::syntax',
    displayName: 'code::syntax',
    category: 'code',
    summary: '多语言语法检查（LSP）',
    description:
      'Syntax-check source files (rust, go, python, ts/js, java, c/c++, c#, lua) using in-process tree-sitter grammars bundled with the service. Optional LSP/compiler fallback. Returns diagnostics (file, line, column, message).',
  },
  {
    name: 'workspace::read_image',
    displayName: 'workspace::read_image',
    category: 'workspace',
    summary: '图片 OCR（vision）',
    description:
      '读取图片中的文字（vision OCR）。用于工作区图片，或 browser_use 截图保存后的路径。',
  },
  {
    name: 'workspace::switch',
    displayName: 'workspace::switch',
    category: 'workspace',
    summary: '切换工作区（需 HITL）',
    description:
      '切换执行工作区（须 HITL）。传 path：在当前用户工作区中按规范化绝对路径查找，已存在同 primaryRoot 的工作区则把本会话迁入，否则用 workspaceName（缺省取路径 basename）新建工作区并迁入，同时该工作区成为新执行根；传 workspaceId：把本会话迁回指定工作区（同一份对话历史，不复制记录）。禁止只改全局 settings。多工作区关闭时：path 永久改全局 workspaceRoot。目标 ',
    hitl: 'workspace_switch',
  },
  {
    name: 'session::search_context',
    displayName: 'session::search_context',
    category: 'session',
    summary: '跨会话检索历史对话',
    description:
      'Search conversation history across sessions from database/memory. Use query terms for keyword match; use filterNotes to record subjective filter intent; use exclude to omit unwanted topics. Returns excerpts with session ',
  },
  {
    name: 'session::set_title',
    displayName: 'session::set_title',
    category: 'session',
    summary: '设置会话侧边栏标题',
    description:
      'Set the sidebar title for this chat thread. Call once early in a new conversation when the title is still the default placeholder. Prefer a short Chinese summary of the user intent (≤40 chars).',
  },
  {
    name: 'cmd::apply_patch',
    displayName: 'apply_patch',
    category: 'cmd',
    summary: '应用 unified / Begin Patch 补丁',
    description:
      '将补丁应用到当前工作区。唯一参数是 patch（unified diff 或 *** Begin Patch）。没有 git 开关、没有 --allow-empty。',
  },
  {
    name: 'cmd::goal::get',
    displayName: 'goal::get',
    category: 'cmd',
    summary: '读取当前线程目标',
    description: 'Return the active thread goal for this session, if any.',
  },
  {
    name: 'cmd::goal::update',
    displayName: 'goal::update',
    category: 'cmd',
    summary: '更新线程目标状态',
    description:
      'Update the thread goal: awaiting_confirm with a clarified objective, or complete after an audit. Cannot pause or clear.',
  },
  {
    name: 'cmd::goal::control',
    displayName: 'goal::control',
    category: 'cmd',
    summary: '用户侧目标控制',
    description:
      'User-initiated goal control: pause (stop auto-continuation), resume/activate (enter or re-enter the pursuit loop), clear (remove the goal).',
  },
  {
    name: 'cmd::plan::clear',
    displayName: 'plan::clear',
    category: 'cmd',
    summary: '清空 Plan 并退出 Plan 模式',
    description: 'Clear the active plan and exit plan mode.',
  },
  {
    name: 'cmd::plan::create',
    displayName: 'plan::create',
    category: 'cmd',
    summary: '进入 Plan 模式并创建 TODO（需审批）',
    description:
      'Enter plan mode: create an ordered must-complete TODO plan (project|feature|problem). Requires HITL (30s auto-approve). Only currentTodo advances one-at-a-time. TODOs live on disk/UI — not in model context.',
    hitl: 'plan_approval',
  },
  {
    name: 'cmd::plan::delete_todo',
    displayName: 'plan::delete_todo',
    category: 'cmd',
    summary: '删除 Plan 中某条 TODO',
    description: 'Delete one plan TODO.',
  },
  {
    name: 'cmd::plan::get',
    displayName: 'plan::get',
    category: 'cmd',
    summary: '查看 Plan 进度摘要',
    description: 'Short summary: progress + currentTodo only.',
  },
  {
    name: 'cmd::plan::update_todo',
    displayName: 'plan::update_todo',
    category: 'cmd',
    summary: '更新 Plan 中某条 TODO',
    description: 'Patch a plan TODO: title and/or status. Completing current auto-assigns next.',
  },
  {
    name: 'cmd::scheduler',
    displayName: 'scheduler',
    category: 'cmd',
    summary: '定时唤醒对话执行任务',
    description:
      '设置定时器与目标任务：到时间自动唤醒当前对话执行目标任务（经服务端接口直接发送，不使用用户气泡）。action=schedule（默认）登记定时任务；action=cancel 取消；action=list 列出当前定时任务。到点若该会话已有运行中的对话，任务会自动入队排队（绝不覆盖、不丢失），等当前对话处理完再执行。',
  },
  {
    name: 'cmd::subagent',
    displayName: 'subagent',
    category: 'cmd',
    summary: '派发隔离子 agent 执行子任务',
    description:
      '派发一个或多个隔离子 agent 执行子任务（复用 AgentRunner，子 agent 可用工具）。task.modelId 填 llm::list_models 返回的 Hub id（或上游模型名）。支持并发：传 tasks 数组并行执行；单个用 task。子 agent 隔离运行，不入主会话。background:true 后台派发（立即返回 runId，稍后用 action=status/wait 查询）；action=sta',
  },
  {
    name: 'workflow::build_link',
    displayName: 'workflow::build_link',
    category: 'workflow',
    summary: '构造 Comfy 风格边引用',
    description:
      '构造一条 ComfyUI 风格边引用 [srcNodeId, outputSlot]。用于组装 prompt.inputs 字段。',
  },
  {
    name: 'workflow::fill_run',
    displayName: 'workflow::fill_run',
    category: 'workflow',
    summary: '按绑定模板填参运行',
    description:
      '【模板填参专用】当前会话已从工作流页绑定模板时使用：只填写可编辑入参 fills（key 为 nodeId.field），系统用模板图提交 Run。不要传完整 prompt，不要调用 workflow::run / workflow::validate。',
  },
  {
    name: 'workflow::get_node_info',
    displayName: 'workflow::get_node_info',
    category: 'workflow',
    summary: '获取节点 INPUT/RETURN 类型',
    description: '获取单个节点的完整 INPUT_TYPES / RETURN_TYPES（对齐 ComfyUI object_info）。',
  },
  {
    name: 'workflow::get_template',
    displayName: 'workflow::get_template',
    category: 'workflow',
    summary: '读取单个工作流模板',
    description: '读取单个工作流模板的完整内容（含 prompt 图），用于在原模板上修改。',
  },
  {
    name: 'workflow::list_nodes',
    displayName: 'workflow::list_nodes',
    category: 'workflow',
    summary: '列出工作流节点类型',
    description:
      '列出工作流可用节点类型（ComfyUI 风格 class_type / 输入输出类型 / 分类）。创建图之前先调用以了解可连线类型。',
  },
  {
    name: 'workflow::list_templates',
    displayName: 'workflow::list_templates',
    category: 'workflow',
    summary: '列出已保存工作流模板',
    description:
      '列出当前用户已保存的工作流模板（id / 名称 / 说明 / 更新时间）。修改模板前先调用以确认 templateId。',
  },
  {
    name: 'workflow::patch_template',
    displayName: 'workflow::patch_template',
    category: 'workflow',
    summary: '增量修改工作流模板图',
    description:
      '增量批量修改工作流模板的 prompt 图：以 ops 数组表达一系列逐点操作（addNode 增节点、removeNode 删节点、renameNode 改节点 id、setInput 设字面量、setLink 连边、removeInput 删输入、updateNode 批量改节点），一次调用可提交多个操作，模型无需每次传整张 prompt 图，避免空格占位与一次性全量改写。返回 applied/skipped/errors 与校验结',
  },
  {
    name: 'workflow::run',
    displayName: 'workflow::run',
    category: 'workflow',
    summary: '提交工作流 Run',
    description:
      '提交工作流 Run：Agent 节点对话写入绑定会话。可用两种方式指定图：① 传 prompt（整张图对象）；② 传 templateId（自动读取该模板的图运行，免回填整图，推荐用于模型修改模板后运行）。sessionId 可省略，默认绑定当前对话会话。返回 run 摘要。',
  },
  {
    name: 'workflow::save_template',
    displayName: 'workflow::save_template',
    category: 'workflow',
    summary: '保存工作流模板',
    description: '将合法 prompt 图保存为用户工作流模板（出现在「工作流」页）。',
  },
  {
    name: 'workflow::update_template',
    displayName: 'workflow::update_template',
    category: 'workflow',
    summary: '修改工作流模板',
    description:
      '直接修改已有工作流模板（名称 / 说明 / prompt 图）。改图前建议先 workflow_get_template，再 workflow::validate，最后调用本工具写回。属于内置工具。',
  },
  {
    name: 'workflow::validate',
    displayName: 'workflow::validate',
    category: 'workflow',
    summary: '校验工作流 prompt 图',
    description:
      '校验 ComfyUI API format 的 prompt 图（拓扑、必填输入、槽位类型兼容）。提交 run / 存模板前应调用。支持两种方式：① 传 prompt（整张图对象）；② 传 templateId（自动读取该模板的图校验，免回填整图）。既无 prompt 也无 templateId 时请先用 workflow::list_templates + workflow::get_template 取得图，或用 workflow:',
  },
  {
    name: 'plugin::configure',
    displayName: 'plugin::configure',
    category: 'plugin',
    summary: '更新已安装插件配置',
    description:
      '更新已安装插件配置：可改 name、description、env、version（version 变更会触发本地重装）。不可改内置/env 只读项。',
  },
  {
    name: 'plugin::import',
    displayName: 'plugin::import',
    category: 'plugin',
    summary: '从 Claude/Codex 配置导入 MCP',
    description:
      '从 Claude Code（.mcp.json / mcpServers JSON）或 Codex（config.toml 的 [mcp_servers.*]）配置文本导入 stdio MCP 并安装到 Hub。HTTP/SSE 会跳过。单包 npm 安装请用 install_plugin。',
  },
  {
    name: 'plugin::install',
    displayName: 'plugin::install',
    category: 'plugin',
    summary: '安装插件或 skill 书',
    description:
      '安装插件或 skill 书。npm 包（如 browser-use-mcp、@scope/pkg）→ 装成 MCP 插件；GitHub（owner/repo[/subdir][@ref]）或 ClawHub（clawhub:owner/slug）→ 装成 skill 书（~/.waw/tui/skills/<id>，不是工具，用 skill::read 读）。source 默认 auto 自动判断。',
  },
  {
    name: 'plugin::list',
    displayName: 'plugin::list',
    category: 'plugin',
    summary: '列出插件 Hub 状态',
    description:
      '列出插件 Hub：含 loaded（进程已激活）/useCount。扩展工具对模型完整可调用需 load_tools；请用 search_tools 搜工具名。',
  },
  {
    name: 'plugin::reload',
    displayName: 'plugin::reload',
    category: 'plugin',
    summary: '重新加载插件',
    description:
      '重新加载插件：传入 id 则重载单个（npm 包会 ensure 本地安装）；不传 id 则重载全部。',
  },
  {
    name: 'slash::scan',
    displayName: 'slash::scan',
    category: 'plugin',
    summary: '重新检测插件斜杠命令',
    description:
      '重新读取已加载插件的 slash 导出并登记到输入框。桌面启动时已检测一次；插件文件改过后再调用。不传参数。',
  },
  {
    name: 'plugin::search',
    displayName: 'plugin::search',
    category: 'plugin',
    summary: '搜索 skill/MCP 插件',
    description:
      '搜索 skill/mcp/plugin：默认搜已安装 Hub + 工具名；source=github|clawhub 时搜远端 skill 市场。可用 loadId 激活已安装插件进程，或 loadRef 安装并激活 npm 包。扩展工具要对本轮模型可调用，请再用 load_tools。',
  },
  {
    name: 'skill::read',
    displayName: 'skill::read',
    category: 'plugin',
    summary: '读取已安装的 skill 书',
    description:
      '读取已安装的 skill 书（GitHub / ClawHub 安装）：默认读 SKILL.md，也可读书内其他文件（如 references/*.md）。skill 不是工具，装了之后用这个读，再照它做。',
  },
  {
    name: 'plugin::uninstall',
    displayName: 'plugin::uninstall',
    category: 'plugin',
    summary: '卸载并删除本地插件',
    description:
      '删除插件：断开 MCP、移除 Hub 元数据；skill 书还会删除 ~/.waw/tui/skills/<id> 目录。',
  },
  {
    name: 'tool::load',
    displayName: 'tool::load',
    category: 'tool',
    summary: '加载扩展工具到本轮可调用列表',
    description:
      '将扩展工具的详细用法加载到本轮上下文，并加入可调用的 tools 列表。不含内置工具（内置已始终可用）。可传 names 数组。',
  },
  {
    name: 'tool::search',
    displayName: 'tool::search',
    category: 'tool',
    summary: '搜索扩展工具摘要（不含内置）',
    description:
      '搜索已连接/已注册的扩展工具（MCP 等），返回名称与简要用法。不含内置工具。需要调用时先 load_tools 加载详情。',
  },
  {
    name: 'sandbox::e2b',
    displayName: 'sandbox::e2b',
    category: 'sandbox',
    summary: 'E2B 隔离沙箱：命令/文件/生命周期',
    description:
      '在内部隔离 E2B 沙箱中执行命令/文件操作/生命周期管理，做安全测试而不影响整体系统。action 可选：run_command（执行命令）、write_file / read_file（沙箱文件系统）、list（沙箱信息）、kill（销毁沙箱）、connect（设置连接地址，支持局域网自托管）、get_config（查看当前连接配置）。run_command 受 shell 黑名单约束，命中会弹窗请求批准。',
  },
  {
    name: 'sandbox::envd',
    displayName: 'sandbox::envd',
    category: 'sandbox',
    summary: '管理本地 envd Docker 容器',
    description:
      '管理本地自托管 E2B 的 envd Docker 容器：start（拉起/创建）、stop（停止）、restart（重启）、status（状态）、logs（日志）。envd 是 E2B 沙箱内的运行时守护进程，SDK debug 模式直连其端口。经 Docker Engine API（dockerode）操作，不经 shell。',
  },
  {
    name: 'mem::add_observations',
    displayName: 'mem::add_observations',
    category: 'memory',
    summary: '知识图谱：追加观察',
    description:
      'Add new observations to existing entities in the knowledge graph. Errors if an entity is not found.',
  },
  {
    name: 'mem::create_entities',
    displayName: 'mem::create_entities',
    category: 'memory',
    summary: '知识图谱：创建实体',
    description:
      'Create multiple new entities in the knowledge graph (entityType + observations). Ignores names that already exist.',
  },
  {
    name: 'mem::create_relations',
    displayName: 'mem::create_relations',
    category: 'memory',
    summary: '知识图谱：创建关系',
    description:
      'Create multiple new relations between entities in the knowledge graph (from -> to, relationType). Skips duplicates.',
  },
  {
    name: 'mem::delete_entities',
    displayName: 'mem::delete_entities',
    category: 'memory',
    summary: '知识图谱：删除实体',
    description:
      'Delete multiple entities and their associated relations from the knowledge graph.',
  },
  {
    name: 'mem::delete_observations',
    displayName: 'mem::delete_observations',
    category: 'memory',
    summary: '知识图谱：删除观察',
    description: 'Delete specific observations from entities in the knowledge graph.',
  },
  {
    name: 'mem::delete_relations',
    displayName: 'mem::delete_relations',
    category: 'memory',
    summary: '知识图谱：删除关系',
    description: 'Delete multiple relations from the knowledge graph.',
  },
  {
    name: 'mem::open_nodes',
    displayName: 'mem::open_nodes',
    category: 'memory',
    summary: '按名称打开知识图谱节点',
    description: 'Open specific nodes in the knowledge graph by their names.',
  },
  {
    name: 'mem::read_graph',
    displayName: 'mem::read_graph',
    category: 'memory',
    summary: '读取完整知识图谱',
    description: 'Read the entire knowledge graph (all entities and relations).',
  },
  {
    name: 'mem::search_nodes',
    displayName: 'mem::search_nodes',
    category: 'memory',
    summary: '搜索知识图谱节点',
    description:
      'Search for nodes in the knowledge graph based on a query (case-insensitive substring match on name / entityType / observations).',
  },
  {
    name: 'llm::list_models',
    displayName: 'llm::list_models',
    category: 'llm',
    summary: '列出 LLM Hub 已配置模型',
    description:
      '列出当前 LLM Hub 已配置的全部模型。返回每条的 Hub id（给 cmd::subagent 的 task.modelId 用）、上游 modelId、供应商名、是否为当前 active。不含 API Key。',
  },
  {
    name: 'bdy::cp',
    displayName: 'bdy::cp',
    category: 'bdy',
    summary: '复制百度网盘文件/目录',
    description: '复制百度网盘文件/目录（filemanager copy）。to 以 / 结尾视为目标目录。',
  },
  {
    name: 'bdy::ls',
    displayName: 'bdy::ls',
    category: 'bdy',
    summary: '列出百度网盘目录',
    description: '列出百度网盘目录。默认 cmd 空间（/apps/baiduyunStorage）；相对路径相对该根。',
  },
  {
    name: 'bdy::mkdir',
    displayName: 'bdy::mkdir',
    category: 'bdy',
    summary: '在百度网盘创建目录',
    description: '在百度网盘创建目录（默认 -p 创建父目录）。对齐 bdy cmd mkdir。',
  },
  {
    name: 'bdy::mv',
    displayName: 'bdy::mv',
    category: 'bdy',
    summary: '移动/重命名百度网盘项',
    description: '移动/重命名百度网盘文件/目录（filemanager move）。to 以 / 结尾视为目标目录。',
  },
  {
    name: 'bdy::rm',
    displayName: 'bdy::rm',
    category: 'bdy',
    summary: '删除百度网盘文件/目录',
    description: '删除百度网盘文件或目录。对齐 bdy cmd rm/delete（filemanager delete）。',
  },
  {
    name: 'bdy::search',
    displayName: 'bdy::search',
    category: 'bdy',
    summary: '按文件名搜索百度网盘',
    description: '按文件名关键字搜索百度网盘（远程 search，递归）。默认 cmd 空间。',
  },
  {
    name: 'browser_use',
    displayName: 'browser_use',
    category: 'browser',
    summary: 'browser-use CLI 自动化浏览器',
    description:
      '使用 browser-use CLI 自动化浏览器。传入 browser-use Python 脚本；可选 url 会先 new_tab。',
  },
  {
    name: 'ui::present',
    displayName: 'ui::present',
    category: 'ui',
    summary: '画廊展示内容并等待用户选择（HITL）',
    description:
      'Show anything to the user in a sandboxed gallery (images, files, Mermaid, markdown, HTML) and wait for a selection. Default 3×3 (nine) grid; optional css/html restyles the iframe only.',
    hitl: 'present',
  },
  {
    name: 'misc::ask_human',
    displayName: 'misc::ask_human',
    category: 'misc',
    summary: '向用户提问并等待回复（HITL）',
    description:
      'Ask the human operator a question and wait for their reply (human-in-the-loop). Use when confirmation or missing information is required.',
    hitl: 'prompt',
  },
  {
    name: 'misc::calc',
    displayName: 'misc::calc',
    category: 'misc',
    summary: '两数四则运算',
    description: '两个数的四则运算：a op b，op 取 add/sub/mul/div',
  },
  {
    name: 'misc::echo',
    displayName: 'misc::echo',
    category: 'misc',
    summary: '原样返回输入，验证工具链路',
    description: '原样返回输入文本，用于验证工具链路是否通畅',
  },
  {
    name: 'misc::now',
    displayName: 'misc::now',
    category: 'misc',
    summary: '返回当前 UTC 时间',
    description: '返回当前 UTC 时间，ISO 8601 格式',
  },
  {
    name: 'misc::remote_agent_daemon',
    displayName: 'misc::remote_agent_daemon',
    category: 'misc',
    summary: '控制远端 Go agent 守护进程',
    description:
      '控制远程 Go agent 的守护进程：可 stop 其 worker（保留 daemon 常驻）、start/restart 重启 worker、status 查询，按 agentId 指定目标。',
  },
]

/**
 * 能力特征标记：渲染分支不靠工具名，而靠这些语义标记。
 *
 * 前四项与 web 的 `web/src/lib/tool-catalog.ts` 语义一致，两端各一份、对照测试守着
 * （见 `catalog.test.ts`）；后四项只服务 desktop 的结构化结果视图（Phase 1/C2），
 * web 尚未消费。
 */
export interface ToolCapability {
  /** 属 shell 类：结果解析为 {stdout,stderr,exitCode} */
  isShell: boolean
  /** apply_patch：patch 用原文展示，避免 JSON.stringify 把真换行显示成 \n */
  isPatch: boolean
  /** workflow run/fill_run：tool_result 需挂进度轨 */
  isWorkflowRun: boolean
  /** plugin install：结果 JSON 需结构化展示 */
  isInstall: boolean
  /** web 搜索：结果 JSON 含 results[]（标题/URL/摘要） */
  isSearchResults: boolean
  /** 语法检查：结果 JSON 含 diagnostics（文件/行/列/消息） */
  isDiagnostics: boolean
  /** fs::list_dir / bdy::ls：结果 JSON 含 entries[] */
  isFileList: boolean
  /** mem::read_graph：结果 JSON 含 entities[]/relations[] */
  isMemoryGraph: boolean
}

const EMPTY_CAP: ToolCapability = {
  isShell: false,
  isPatch: false,
  isWorkflowRun: false,
  isInstall: false,
  isSearchResults: false,
  isDiagnostics: false,
  isFileList: false,
  isMemoryGraph: false,
}

function capability(over: Partial<ToolCapability>): ToolCapability {
  return { ...EMPTY_CAP, ...over }
}

/** 名称前缀与目录分类不一致的别名：`mem::*` 属于 memory 域。 */
const PREFIX_CATEGORY: Record<string, string> = { mem: 'memory' }

/**
 * 从工具名 + 分类推断能力特征。规则以「分类 + 名称末段」表达并集中在此字典：
 * 新增工具只改这里，不改业务组件。分类缺省取工具名 `::` 前缀（`mem` 归 memory），
 * 与 web 的判定规则同义；名称末段让显式传分类、不带前缀的调用也能命中
 * （如 `toolCapability('ls', 'bdy')`）。
 */
export function toolCapability(name: string, category?: string): ToolCapability {
  const n = name || ''
  const prefix = n.includes('::') ? n.slice(0, n.indexOf('::')) : ''
  const base = n.includes('::') ? n.slice(n.lastIndexOf('::') + 2) : n
  const cat = category || PREFIX_CATEGORY[prefix] || prefix || ''
  if (cat === 'shell' || base === 'bash' || base === 'run_command') {
    return capability({ isShell: true })
  }
  if (base === 'apply_patch') {
    return capability({ isPatch: true })
  }
  if (cat === 'workflow' && (base === 'run' || base === 'fill_run')) {
    return capability({ isWorkflowRun: true })
  }
  if (cat === 'plugin' && base === 'install') {
    return capability({ isInstall: true })
  }
  if (cat === 'web' && base === 'search') {
    return capability({ isSearchResults: true })
  }
  if (cat === 'code' && base === 'syntax') {
    return capability({ isDiagnostics: true })
  }
  if ((cat === 'fs' && base === 'list_dir') || (cat === 'bdy' && base === 'ls')) {
    return capability({ isFileList: true })
  }
  if (cat === 'memory' && base === 'read_graph') {
    return capability({ isMemoryGraph: true })
  }
  return EMPTY_CAP
}

export function toolDisplayName(name: string): string {
  return name.startsWith('cmd::') ? name.slice(5) : name
}

export function categoryLabel(category: string): string {
  return TOOL_CATEGORY_META[category]?.label ?? category
}

export function hitlLabel(kind: string | undefined): string | null {
  if (kind === 'shell_approval') return 'Shell 审批'
  if (kind === 'workspace_switch') return '工作区审批'
  if (kind === 'plan_approval') return 'Plan 审批'
  if (kind === 'prompt') return '需回复'
  if (kind === 'present') return '画廊选择'
  return null
}

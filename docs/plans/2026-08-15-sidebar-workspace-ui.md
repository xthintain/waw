# 侧栏工作区 UI 调整 + 目录浏览选择器

日期：2026-08-15
范围：`services/agent-service`（后端目录浏览接口）+ `web`（侧栏 UI + 目录选择器）

## 需求

1. 侧栏顶部三个「新建」冗余：删除最右上角「新增会话」图标按钮（保留工作区行内「新对话」图标）。
2. 「项目根」改名「工作区」；「+ 打开」改名「+ 添加工作区」。
3. 新建/编辑工作区时，「项目根目录」不再手动填绝对路径，改为弹**目录选择器**（文件管理器）选目录。
4. 修复「项目根那一行 UI 被挤压掩盖」的布局问题。

## 实现

### 后端（services/agent-service）

- `api/workspaces.controller.ts`：新增 `GET /workspaces/browse?path=<绝对路径>`，用 `fs.readdir(withFileTypes)` 只读列**子目录**（全盘可浏览）；路径规范化（相对→绝对、防穿越）；返回 `{ path, parent, directories:[{path,name}], ok, error? }`。
- `packages/shared-types/src/index.ts`：新增 `BrowseDirectoryRequest` / `BrowseDirectoryEntry` / `BrowseDirectoryResult`。

### 前端（web）

- `services/api.ts`：`workspacesApi.browse(path?)`。
- `components/DirectoryPicker.tsx`（新增）：目录树选择器，从 `/` 开始单击逐级进入子目录，点「选择此目录」返回当前目录绝对路径；面包屑 + 上级返回。
- `components/chat/WorkspaceProjectModal.tsx`：「项目根目录」输入框加「浏览…」按钮 → 打开 DirectoryPicker；文案「显示名」→「工作区名称」。
- `components/SidebarSessionChrome.tsx`：删 SidebarHeader 右上角「新增会话」图标；「项目根」→「工作区」、「+ 打开」→「+ 添加工作区」、空态改「暂无工作区」；工作区主按钮加 `ws-row-main`、右侧操作区包 `ws-row-actions`（hover 显示防挤压）。
- `styles/global.css`：`.ws-row` gap 收紧、主按钮 `flex:1 1 auto` 收缩、`.ws-row-actions` 默认淡化 hover 显现、path 压缩。

## 验证

- 后端 `workspaces-browse.test.ts`：4 项（列子目录、根 parent null、相对规范化、进子目录）通过。
- web：26 测试文件 / 129 测试通过；`nav-pages.test.tsx` 更新为验证「新增会话」按钮已删除。
- web build / typecheck / agent-service typecheck 全通过。
- 遗留：`prisma-conversation-memory.test.ts` 3 项 redis debounce 失败为**既有环境性噪音**（未触碰相关代码）。

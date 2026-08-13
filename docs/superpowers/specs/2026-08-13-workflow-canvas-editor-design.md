# 工作流模板画布编辑器设计（ComfyUI / LiteGraph）

日期：2026-08-13  
项目：webui-agent-workspace  
状态：已批准（2026-08-13；同日修订：画布内 Run / 调试）

## 1. 目标与范围

在侧栏「工作流」页为用户提供 **ComfyUI 风格网格画布**，用于：

1. **新建模板**：从「新建模板」进入画布，手动画节点与连线后保存。
2. **编辑模板**：模板卡片「编辑」进入同一画布；含模型通过 `workflow_*` 工具生成的模板，须能正确展示并允许手改后覆盖保存。
3. **调试运行**：画布内可对当前图 **校验 → 提交 Run → 看节点进度 / 取消**，不必先存模板或跳到工具 Hub（工具 Hub 入口保留、不删）。

技术取向：迁入 **Comfy 系 LiteGraph** 画布核（网格、连线、节点交互），业务层与页面 **全程 TypeScript**。图数据契约仍为本仓库已有的 **ComfyUI API prompt**（`WorkflowPrompt`）。

### 1.1 做

- 画布：网格、缩放/平移、添加节点、槽位连线、多选/框选、删除、网格吸附、小地图、撤销/重做。
- 节点库：来自 `GET /workflows/object_info`，动态注册到 LiteGraph。
- 双向转换：`LGraph` ↔ `WorkflowPrompt`；布局写入节点 `_meta.ui`（见 §3）。
- 保存：create → `POST /workflows/templates`；edit → `PATCH /workflows/templates/:id`。
- **运行 / 调试**：`validate` → `POST /workflows/runs`（绑定 session）→ 轮询 `GET /workflows/runs/:id`；展示节点状态；支持取消；写入 `useWorkflowRunStore` 以便切到聊天页仍可见 Run Rail。
- 顶栏可编辑名称/说明；会话选择器；折叠「高级 / 原始 JSON」作为后备。
- 缺坐标模板：首次打开按拓扑自动排布一次（不强制写回，直到用户保存）。
- 运行中节点在画布上着色（pending / running / completed / failed），便于对照调试。

### 1.2 不做（本版）

- **不改动**工具 Hub 既有「工作流运行」页签实现（可并存；不强制删除）。
- 不整站嵌入 `ComfyUI_frontend` / 不依赖 Comfy Python 后端。
- 不做分组节点、注释节点、协作光标、美化自动布局算法（仅缺坐标时的一次落盘排布）。
- 不引入 React Flow 作为主画布。
- 不做单节点「只跑到此」的局部执行（整图 Run；节点着色来自整图进度）。

## 2. 入口与页面流

### 2.1 挂载

- 路由仍为 zustand `view === 'workflows'`（`WorkflowsPage`）。
- 编辑器为工作流页内的 **全高编辑态**（覆盖模板列表区域，或同级切换），不是工具 Hub 弹层。

### 2.2 进入

| 入口             | 模式     | 行为                                         |
| ---------------- | -------- | -------------------------------------------- |
| 「新建模板」     | `create` | 空图或内置最小样例图；名称/说明为空待填      |
| 模板卡片「编辑」 | `edit`   | 载入该模板 prompt；顶栏填入 name/description |

原「新建模板」弹窗里的 JSON 表单 **降级**：默认走画布；JSON 仅在画布「高级」区保留。

### 2.3 离开

- 「返回 / 关闭」：若有未保存变更，确认后丢弃并回到模板列表；若有进行中的 Run，不强制取消（可继续在聊天 Run Rail 查看）。
- 「保存」成功后可选择留在编辑器或回列表（默认留在编辑器，便于保存后立刻 Run）。

## 3. 数据模型

### 3.1 图（已有）

- `WorkflowPrompt`：`nodeId → { class_type, inputs, _meta? }`
- 边：写在 `inputs[field] = [srcNodeId, outputSlot]`（`WorkflowLink`）
- 校验：`POST /workflows/validate`（拓扑、必填、槽位类型）

### 3.2 布局（新增约定）

```ts
// WorkflowNode._meta 扩展（向后兼容：缺省字段忽略）
_meta?: {
  title?: string
  ui?: { x: number; y: number }
}
```

- LiteGraph 节点 `pos` ↔ `_meta.ui.{x,y}`。
- 模型生成的模板通常无 `ui`：打开时用简单拓扑层级 + 固定间距排布；用户保存后坐标持久化。
- `_meta.title` 可与节点显示名同步（可选）。

### 3.3 LiteGraph 注册

- 启动编辑器时拉取 `object_info`。
- 每个 `class_type` 注册一个节点类型：输入/输出槽名与类型来自 object_info 的 `input` / `output` / `output_name`。
- 字面量输入（非 link）在节点 widgets 中编辑，写回 `inputs`。

## 4. 技术选型与目录

### 4.1 依赖

- npm 钉死：`@comfyorg/litegraph@0.17.2`（Comfy 系；带类型）。
- 前端集成与适配器：**TypeScript only**（`web/src`）。

### 4.2 建议路径

```
web/src/components/workflows/canvas/
  WorkflowCanvasEditor.tsx     # 编辑器壳：顶栏 + 画布 + 调试条 + 高级 JSON
  LiteGraphHost.tsx            # canvas 挂载 / resize / 生命周期
  node-registry.ts             # object_info → LiteGraph.registerNodeType
  prompt-graph.ts              # graphToPrompt / promptToGraph + 自动排布
  editor-toolbar.tsx           # 保存、校验、运行、取消、撤销等
  run-debug-panel.tsx          # Run 状态 / 节点进度 / 错误摘要
  apply-run-progress.ts        # WorkflowRunSummary.nodes → 画布节点着色
  types.ts
```

模板列表改动：`WorkflowTemplatesPanel.tsx`（新建入口、编辑按钮；JSON 弹窗降级）。

复用：`workflowsApi`、`useWorkflowRunStore`、会话列表 API（与 `WorkflowRunPanel` 同契约）。

### 4.3 适配要点

- React 18 下 LiteGraph 挂在 `useEffect` + `ref` 的 `<canvas>`；卸载时销毁 `LGraph`/`LGraphCanvas`。
- 撤销/重做：LiteGraph history 优先；不足则用 prompt 快照栈。
- 主题：画布可保留 Comfy 深色网格；顶栏/调试条跟随本站暖色 UI。

## 5. UI 结构

```
┌──────────────────────────────────────────────────────────────┐
│ ← 返回  名称  说明  会话▾  校验  运行  取消  保存  ⋮高级JSON │
├──────────┬───────────────────────────────────┬───────────────┤
│ 节点库   │         LiteGraph 画布             │ 调试面板      │
│ 搜索     │     网格 / 连线 / 小地图            │ status/进度   │
│ 分类列表 │     （节点按 Run 状态着色）         │ 错误 / outputs│
└──────────┴───────────────────────────────────┴───────────────┘
```

- **会话**：默认当前 `activeSessionId`；可下拉改选（与工具 Hub 跑图一致，Run 必绑 session）。
- **运行**：对**当前画布图**提交（不要求先保存模板）；busy 时禁用再点，可「取消」。
- **调试面板**：展示 `WorkflowRunSummary`（status、progress、当前节点、error、outputs）；与画布着色同步。

## 6. 流程

### 6.1 保存

1. 名称必填。
2. `graphToPrompt`（含 `_meta.ui`）→ create 或 patch。
3. 失败留在编辑器并提示。

### 6.2 校验

`graphToPrompt` → `workflowsApi.validate` → 顶栏/调试区展示 order 或 errors。

### 6.3 运行（调试）

1. 必须已选 `sessionId`。
2. 先 `validate`；失败则不提交。
3. `createRun({ sessionId, prompt })` → `setActiveRunId(sessionId, run.id)`。
4. 轮询 `getRun`（约 500–1000ms，与 Run Rail 同量级）直至终态。
5. 用 `run.nodes` 调用 `applyRunProgress` 更新画布节点颜色/边框。
6. 「取消」→ `cancelRun`。

未保存的图也可 Run；保存与 Run 解耦。

### 6.4 高级 JSON

编辑后「应用」→ `promptToGraph` 重载；非法 JSON 拒绝。

## 7. 测试与验收

### 7.1 自动化

- `prompt-graph`：三节点 round-trip；无坐标自动排布。
- `apply-run-progress`：根据 `nodes[]` 映射状态色（纯函数测）。
- 页面：有「编辑」；「新建模板」进编辑器；顶栏存在「运行」（可 mock API）。

### 7.2 手工验收

- [ ] 新建：画图 → 校验 → 选会话 → 运行 → 见进度与节点着色 → 终态 outputs/错误。
- [ ] 运行中可取消。
- [ ] 未保存也可 Run；保存后坐标保留。
- [ ] 模型无 `ui` 模板可打开编辑。
- [ ] 切到聊天页，同一 session 的 Run Rail 仍能看到该 Run。
- [ ] 工具 Hub「工作流运行」仍可用。

## 8. 风险与缓解

| 风险                          | 缓解                                                 |
| ----------------------------- | ---------------------------------------------------- |
| `@comfyorg/litegraph` 归档    | 版本钉死；必要时 vendor                              |
| object_info 字段差异          | 只依赖本仓库 object_info 形状                        |
| Run 与编辑并发改图            | 运行中锁定图编辑或提示「运行中修改不生效于当前 Run」 |
| 双入口（画布 vs Hub）行为分叉 | 共用 `workflowsApi` + `useWorkflowRunStore`          |

## 9. 与既有文档关系

- 更新 `docs/architecture.md`：模板新建/编辑/调试使用 LiteGraph 画布；工具 Hub 运行入口保留。
- Run Rail 设计不变；画布 Run 须写入同一 `activeRunId` store。

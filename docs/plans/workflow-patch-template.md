# workflow::patch_template — 模板增量补丁工具（Q74 / scaffold feature）

- 分支：`feature/e2b-sandbox-tool`
- 状态：已完成（实现 + 单测 + 回归）

## 背景

`workflow::update_template` 只能整图替换，模型改模板时必须一次性重建整张 `prompt` 图，导致：

- **空格占位**：重建整图时模型常在字段间吐出多余空格，破坏图结构。
- **无法逐点修改**：只改一个节点也要重传整图，量大、易错。

## 方案

新增内置工具 `workflow::patch_template`：用 `ops` 数组表达逐点增量操作，模型只需描述「加/删/改哪个节点、连哪条边」，无需重建整图。

### 操作集

| op            | 说明                                                                   |
| ------------- | ---------------------------------------------------------------------- |
| `addNode`     | 加节点（nodeId + class_type + inputs/title；onExists=error/overwrite） |
| `removeNode`  | 删节点（strict=true 下游仍引用则报错；默认自动清除引用）               |
| `renameNode`  | 改节点 id（默认同步更新指向旧 id 的边引用）                            |
| `setInput`    | 设某节点某字段字面量                                                   |
| `setLink`     | 连边（nodeId.field ← src 节点 slot 槽输出）                            |
| `removeInput` | 删某字段                                                               |
| `updateNode`  | 批量合并/替换某节点 inputs（replaceAll）                               |

### 实现位置

- `services/agent-service/src/workflow/graph/patch.ts`：纯函数 `applyWorkflowPatch`，复用现有 `validateWorkflowPrompt`。
- `services/agent-service/src/business/tools/workflow.tools.ts`：注册 `workflow::patch_template`（get → patch → update 写回）。
- `services/agent-service/src/business/tools/workflow-session-tools.ts`：加入填参模式隐藏清单。

### 测试

- `test/workflow-patch.tool.test.ts`：7 种 op 单测 + 工具级持久化。
- typecheck / eslint / prettier / nest build 通过；workflow 相关测试 21 例全绿。

## 影响面

- 仅 agent-service 三个文件；shared-types / web / gateway / auth 零改动。
- 纯新增工具，不触碰现有 update_template / run / fill_run 路径。

## 回滚

- git revert 三个文件即可。

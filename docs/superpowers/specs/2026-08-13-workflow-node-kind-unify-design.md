# 工作流节点 Kind 统一（注册 = 执行）设计

日期：2026-08-13  
状态：已批准并实现（2026-08-13）  
范围：仅重构接线；不新增业务节点、不做插件动态注册

---

## 1. 背景与问题

当前内置节点（13 个 `class_type`）的 **UI/校验元数据** 与 **运行时执行器** 分两处维护：

| 职责                       | 文件                                                   | 内容               |
| -------------------------- | ------------------------------------------------------ | ------------------ |
| 注册（object_info / 校验） | `services/agent-service/src/workflow/nodes/catalog.ts` | `NODE_DEFINITIONS` |
| 执行                       | `.../nodes/registry.ts` + `*.node.ts`                  | `EXECUTORS`        |

两边无编译期绑定。漏改 `registry` 时，节点仍会出现在画布节点库，Run 时才抛 `no executor for …`。`fill-slots.ts` 另有硬编码的 `INPUT_CLASS_TYPES`，入口节点清单也是第三份真相。

**现状**：13 个 catalog 节点均有真实 executor，无 stub。本设计不扩节点能力，只把「定义 + 执行」绑成同一分支。

---

## 2. 目标

1. 新增节点（未来）时，**一个 Kind 文件 + 在 `ALL_NODE_KINDS` 登记一行** 即可同时进入 object_info 与执行表。
2. 对外行为零变化：HTTP `object_info`、校验、Run、worker、画布、模型工具签名不变。
3. 测试锁死：catalog keys ≡ executor keys；`fillable` 元数据完整。

非目标（明确不做）：

- 新业务节点（HTTP、map、短路 Switch 等）
- 插件 / 运行时动态注册 `class_type`
- 改前端 LiteGraph / 画布 widget
- 改 `execute-graph` 调度语义（仍串行拓扑）

---

## 3. 核心契约

新建 `services/agent-service/src/workflow/nodes/kind.ts`：

```ts
export interface NodeKind {
  def: WorkflowNodeDefinition
  execute: NodeExecutor
  /** 是否作为入口填参槽（替代 fill-slots 硬编码 INPUT_CLASS_TYPES） */
  fillable?: boolean
  /** fillable 时必填：填参值类型 */
  fillValueType?: 'string' | 'number' | 'boolean' | 'json'
}

export function defineNode(kind: NodeKind): NodeKind {
  return kind
}
```

`NodeKind` 是注册与执行的唯一源。`defineNode` 仅作标识与未来扩展钩子（校验、冻结等），一期可原样返回。

---

## 4. 目录与迁移

```
workflow/nodes/
  kind.ts                 # NodeKind / defineNode
  kinds/
    index.ts              # ALL_NODE_KINDS
    inputs.ts             # InputText / InputJson / InputInt / InputFloat / InputBoolean
    agent.ts
    tool.ts
    output.ts
    text-combine.ts
    text-template.ts
    json-get.ts
    switch.ts
    note.ts
  catalog.ts              # 薄封装：从 ALL 派生 list/get/known
  registry.ts             # 薄封装：从 ALL 派生 getNodeExecutor
  comfy-schema.ts         # 不变
  exec-types.ts           # 不变
  # 删除：agent.node.ts, input.node.ts, output.node.ts, tool.node.ts, utility.node.ts
```

### 4.1 文件拆分约定

- 五个 Input*：同属入口、逻辑短，合并为 `kinds/inputs.ts`。
- Agent / Tool / Output 及 utility 各节点：一节点一文件，避免再回到大杂烩。
- 每个 kind 文件形态：

```ts
export const InputText = defineNode({
  def: { class_type: 'InputText' /* 现有 catalog 字段原样迁移 */ },
  execute: async (inputs) => {
    /* 现有 executor 原样迁移 */
  },
  fillable: true,
  fillValueType: 'string',
})
```

### 4.2 派生规则

`kinds/index.ts`：

```ts
export const ALL_NODE_KINDS: NodeKind[] = [
  InputText,
  InputJson,
  InputInt,
  InputFloat,
  InputBoolean,
  Agent,
  Tool,
  Output,
  TextCombine,
  TextTemplate,
  JsonGet,
  Switch,
  Note,
]
```

顺序与现 `NODE_DEFINITIONS` 保持一致（稳定 `object_info` 键顺序，便于 diff）。

- `catalog.ts`：`NODE_DEFINITIONS = ALL_NODE_KINDS.map(k => k.def)`；`getNodeDefinition` / `listNodeDefinitions` / `knownClassTypes` 签名不变。
- `registry.ts`：由 `ALL_NODE_KINDS` 构建 `Map`/`Record`；`getNodeExecutor` 签名不变；继续 `export type { NodeExecContext, NodeExecutor }`。
- `fill-slots.ts`：`INPUT_CLASS_TYPES` / `valueTypeFor` 改为从 kinds 派生（例如 `fillableKinds()` 辅助函数放在 `kinds/index.ts` 或 `catalog.ts`），**不再硬编码 class_type 字符串集合**。

### 4.3 删除旧文件

迁移完成后删除 `*.node.ts`（agent/input/output/tool/utility）。所有 import 改指向 `kinds/*` 或经 catalog/registry 间接使用。

---

## 5. 对外兼容面（必须保持）

| 消费者                            | 期望                          | 策略                          |
| --------------------------------- | ----------------------------- | ----------------------------- |
| `GET /workflows/object_info`      | 字段形状不变                  | 仍 `toObjectInfoEntry(def)`   |
| `validateWorkflowPrompt`          | 同一套 known types / 槽位规则 | 仍读 catalog                  |
| `executeWorkflowGraph`            | `getNodeExecutor(class_type)` | registry 薄封装               |
| `extractFillSlots` / launch 填参  | 五个 Input* 可填              | `fillable` 派生，结果集合不变 |
| 前端画布 / LiteGraph              | 吃 object_info                | 无改动                        |
| 模型工具 `workflow_list_nodes` 等 | 同 catalog                    | 无改动                        |
| worker                            | 同一套 nodes 模块             | 无改动                        |

执行语义（返回槽位数、错误信息、Agent/Tool 行为）逐字迁移，禁止「顺手重构」业务逻辑。

---

## 6. 测试

在 `services/agent-service/test/workflow-catalog.test.ts`（或新建 `workflow-node-kinds.test.ts`）增加：

1. **对齐锁**：`listNodeDefinitions().map(d => d.class_type)` 排序后等于 `ALL_NODE_KINDS` 上所有可 `getNodeExecutor` 的 key；且每个 `class_type` 唯一。
2. **fillable 完整**：凡 `fillable === true` 必须有 `fillValueType`；`extractFillSlots` 覆盖的 class_type 集合等于 fillable 集合。
3. **回归**：保留现有 catalog / graph / runner / fill-slots 测试，全部保持绿色。

不要求对每个 executor 重写单测（已有 runner 覆盖主路径）。

---

## 7. 实施顺序（概要）

1. 加 `kind.ts` + 空 `kinds/index.ts`。
2. 按节点迁入 `kinds/*`（先 inputs，再 utility，再 agent/tool/output）。
3. 改 `catalog.ts` / `registry.ts` / `fill-slots.ts` 为派生。
4. 删旧 `*.node.ts`，修 import。
5. 加对齐测试，跑 agent-service 相关 vitest。
6. （可选）`docs/architecture.md` 一句说明「节点以 NodeKind 为唯一源」。

建议在独立 git 分支上完成（例如 `refactor/workflow-node-kinds`），与画布 UI 改动解耦。

---

## 8. 风险与缓解

| 风险                                    | 缓解                                                                   |
| --------------------------------------- | ---------------------------------------------------------------------- |
| 迁移时改到执行逻辑                      | 逐文件复制；runner 测试护航                                            |
| `object_info` 键顺序变化导致无谓 diff   | `ALL_NODE_KINDS` 顺序对齐旧 catalog                                    |
| 循环依赖（kind → exec-types ↔ catalog） | kind 只依赖 `comfy-schema` + `exec-types`；catalog/registry 依赖 kinds |
| fill-slots 行为漂移                     | 测试断言 fillable 集合与旧 Input* 五类一致                             |

---

## 9. 成功标准

- [x] 仅存在一份节点清单：`ALL_NODE_KINDS`
- [x] 新增节点的文档路径变为：新建 `kinds/foo.ts` + `index` 登记一行
- [x] 对外 API / 画布 / Run 行为与迁移前一致
- [x] 对齐测试与现有 workflow 测试全部通过

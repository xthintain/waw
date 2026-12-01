# Workflow Node Kind Unify Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把工作流节点的 object_info 注册与运行时执行绑成同一 `NodeKind` 源，现有 13 个节点行为不变。

**Architecture:** 新增 `defineNode` / `NodeKind`；每个节点（或 Input* 族）一个 `kinds/*.ts`；`ALL_NODE_KINDS` 为唯一清单；`catalog.ts` / `registry.ts` / `fill-slots.ts` 全部从该清单派生。删除旧的 `*.node.ts` 双表维护。

**Tech Stack:** NestJS agent-service、TypeScript、vitest、现有 `@waw/shared-types` WorkflowPrompt 契约。

**Spec:** `docs/superpowers/specs/2026-08-13-workflow-node-kind-unify-design.md`

## Global Constraints

- **零行为变化**：`object_info` 字段、校验、Run、worker、填参槽集合、executor 返回值与错误文案均与迁移前一致。
- **禁止**新增业务节点、插件动态注册、改 `execute-graph` 调度、改前端画布。
- `def` / `execute` 从现有 `catalog.ts` 与 `*.node.ts` **原样搬迁**（含 Agent catalog 文案；不顺手「修正」业务逻辑）。
- `ALL_NODE_KINDS` 顺序必须与现 `NODE_DEFINITIONS` 一致（见下方顺序表）。
- 提交 git 仅在用户明确要求时执行；计划中的 Commit 步骤视为可选检查点，默认跳过。
- 建议在分支 `refactor/workflow-node-kinds` 上实施。

### `ALL_NODE_KINDS` 固定顺序

1. InputText
2. InputJson
3. InputInt
4. InputFloat
5. InputBoolean
6. Agent
7. Tool
8. Output
9. TextCombine
10. TextTemplate
11. JsonGet
12. Switch
13. Note

## File map

| Path                                                               | Responsibility                                                                    |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `services/agent-service/src/workflow/nodes/kind.ts`                | `NodeKind` / `defineNode`                                                         |
| `services/agent-service/src/workflow/nodes/kinds/inputs.ts`        | 五个 Input* kind（fillable）                                                      |
| `services/agent-service/src/workflow/nodes/kinds/agent.ts`         | Agent                                                                             |
| `services/agent-service/src/workflow/nodes/kinds/tool.ts`          | Tool                                                                              |
| `services/agent-service/src/workflow/nodes/kinds/output.ts`        | Output                                                                            |
| `services/agent-service/src/workflow/nodes/kinds/text-combine.ts`  | TextCombine                                                                       |
| `services/agent-service/src/workflow/nodes/kinds/text-template.ts` | TextTemplate                                                                      |
| `services/agent-service/src/workflow/nodes/kinds/json-get.ts`      | JsonGet                                                                           |
| `services/agent-service/src/workflow/nodes/kinds/switch.ts`        | Switch                                                                            |
| `services/agent-service/src/workflow/nodes/kinds/note.ts`          | Note                                                                              |
| `services/agent-service/src/workflow/nodes/kinds/index.ts`         | `ALL_NODE_KINDS` + fillable 辅助                                                  |
| `services/agent-service/src/workflow/nodes/catalog.ts`             | 薄封装，从 ALL 派生                                                               |
| `services/agent-service/src/workflow/nodes/registry.ts`            | 薄封装，从 ALL 派生                                                               |
| `services/agent-service/src/workflow/graph/fill-slots.ts`          | 用 fillable 派生，去掉硬编码 Set                                                  |
| `services/agent-service/test/workflow-node-kinds.test.ts`          | 对齐锁 + fillable 完整性                                                          |
| 删除                                                               | `agent.node.ts` `input.node.ts` `output.node.ts` `tool.node.ts` `utility.node.ts` |
| 可选                                                               | `docs/architecture.md` 一句 NodeKind 说明                                         |

---

### Task 1: `kind.ts` + 对齐失败测试

**Files:**

- Create: `services/agent-service/src/workflow/nodes/kind.ts`
- Create: `services/agent-service/test/workflow-node-kinds.test.ts`
- Create: `services/agent-service/src/workflow/nodes/kinds/index.ts`（先导出空数组，测试驱动后续任务填满）

**Interfaces:**

- Produces: `NodeKind`, `defineNode(kind: NodeKind): NodeKind`, `ALL_NODE_KINDS: NodeKind[]`

- [ ] **Step 1: 写 `kind.ts`**

```ts
import type { WorkflowNodeDefinition } from './comfy-schema'
import type { NodeExecutor } from './exec-types'

export interface NodeKind {
  def: WorkflowNodeDefinition
  execute: NodeExecutor
  fillable?: boolean
  fillValueType?: 'string' | 'number' | 'boolean' | 'json'
}

export function defineNode(kind: NodeKind): NodeKind {
  return kind
}
```

- [ ] **Step 2: 写最小 `kinds/index.ts`**

```ts
import type { NodeKind } from '../kind'

/** 内置节点唯一清单；顺序见 implementation plan */
export const ALL_NODE_KINDS: NodeKind[] = []

export function listFillableKinds(): NodeKind[] {
  return ALL_NODE_KINDS.filter((k) => k.fillable === true)
}

export function fillableClassTypes(): Set<string> {
  return new Set(listFillableKinds().map((k) => k.def.class_type))
}

export function fillValueTypeFor(classType: string): NodeKind['fillValueType'] | undefined {
  const kind = ALL_NODE_KINDS.find((k) => k.def.class_type === classType)
  return kind?.fillable ? kind.fillValueType : undefined
}
```

- [ ] **Step 3: 写失败测试 `workflow-node-kinds.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { listNodeDefinitions } from '../src/workflow/nodes/catalog'
import { getNodeExecutor } from '../src/workflow/nodes/registry'
import { ALL_NODE_KINDS, fillableClassTypes, fillValueTypeFor } from '../src/workflow/nodes/kinds'
import { extractFillSlots } from '../src/workflow/graph/fill-slots'
import type { WorkflowPrompt } from '@waw/shared-types'

describe('NodeKind unify', () => {
  it('ALL_NODE_KINDS class_type 唯一且非空', () => {
    const types = ALL_NODE_KINDS.map((k) => k.def.class_type)
    expect(types.length).toBeGreaterThan(0)
    expect(new Set(types).size).toBe(types.length)
  })

  it('catalog keys === executor keys === ALL_NODE_KINDS', () => {
    const fromKinds = ALL_NODE_KINDS.map((k) => k.def.class_type).sort()
    const fromCatalog = listNodeDefinitions()
      .map((d) => d.class_type)
      .sort()
    expect(fromCatalog).toEqual(fromKinds)
    for (const t of fromKinds) {
      expect(getNodeExecutor(t), `missing executor: ${t}`).toBeTypeOf('function')
    }
  })

  it('fillable 节点都有 fillValueType；与 extractFillSlots 覆盖集一致', () => {
    for (const k of ALL_NODE_KINDS.filter((x) => x.fillable)) {
      expect(k.fillValueType, k.def.class_type).toBeTruthy()
    }
    const fillable = [...fillableClassTypes()].sort()
    expect(fillable).toEqual(
      ['InputBoolean', 'InputFloat', 'InputInt', 'InputJson', 'InputText'].sort(),
    )
    const prompt: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: 'a' } },
      '2': { class_type: 'InputJson', inputs: { value: null } },
      '3': { class_type: 'InputInt', inputs: { value: 1 } },
      '4': { class_type: 'InputFloat', inputs: { value: 1.5 } },
      '5': { class_type: 'InputBoolean', inputs: { value: true } },
      '6': { class_type: 'Note', inputs: { value: 'x' } },
    }
    const slotTypes = [...new Set(extractFillSlots(prompt).map((s) => s.classType))].sort()
    expect(slotTypes).toEqual(fillable)
    expect(fillValueTypeFor('InputText')).toBe('string')
    expect(fillValueTypeFor('InputJson')).toBe('json')
    expect(fillValueTypeFor('InputInt')).toBe('number')
    expect(fillValueTypeFor('InputFloat')).toBe('number')
    expect(fillValueTypeFor('InputBoolean')).toBe('boolean')
    expect(fillValueTypeFor('Note')).toBeUndefined()
  })
})
```

- [ ] **Step 4: 跑测试确认失败**

Run:

```bash
cd <repo>/services/agent-service && pnpm test -- test/workflow-node-kinds.test.ts
```

Expected: FAIL（`ALL_NODE_KINDS` 为空，或 catalog/executor 尚未派生）

- [ ] **Step 5: Commit（可选）**

```bash
git add services/agent-service/src/workflow/nodes/kind.ts \
  services/agent-service/src/workflow/nodes/kinds/index.ts \
  services/agent-service/test/workflow-node-kinds.test.ts
git commit -m "test: add NodeKind unify alignment tests"
```

---

### Task 2: 迁入五个 Input* kinds

**Files:**

- Create: `services/agent-service/src/workflow/nodes/kinds/inputs.ts`
- Modify: `services/agent-service/src/workflow/nodes/kinds/index.ts`

**Interfaces:**

- Consumes: `defineNode` from `../kind`
- Produces: `InputText`, `InputJson`, `InputInt`, `InputFloat`, `InputBoolean`（均 `NodeKind`）

- [ ] **Step 1: 写 `kinds/inputs.ts`**

从 `catalog.ts` 拷贝五个 Input* 的 `def`；从 `input.node.ts` + `utility.node.ts` 拷贝对应 `execute`。五个均设 `fillable: true` 与：

| class_type   | fillValueType |
| ------------ | ------------- |
| InputText    | `'string'`    |
| InputJson    | `'json'`      |
| InputInt     | `'number'`    |
| InputFloat   | `'number'`    |
| InputBoolean | `'boolean'`   |

`InputText` 示例（其余同构，def/execute 原样）：

```ts
import { defineNode } from '../kind'

export const InputText = defineNode({
  def: {
    class_type: 'InputText',
    display_name: 'Text Input',
    category: 'input',
    description: '字符串入口。',
    search_aliases: ['text', 'string', 'prompt'],
    input_types: {
      required: { text: ['STRING', { multiline: true, default: '' }] },
    },
    return_types: ['STRING'],
    return_names: ['text'],
  },
  execute: async (inputs) => {
    const text = inputs.text == null ? '' : String(inputs.text)
    return [text]
  },
  fillable: true,
  fillValueType: 'string',
})
```

`InputJson.execute`：`return [inputs.value ?? null]`  
`InputInt.execute`：`Math.trunc` 有限数，否则 `0`  
`InputFloat.execute`：有限数否则 `0`  
`InputBoolean.execute`：boolean / `'true'|'1'` 字符串 / `Boolean(v)`（与 `utility.node.ts` 一致）

- [ ] _*Step 2: 把五个 Input* 挂进 `ALL_NODE_KINDS` 前五位_*

```ts
import { InputBoolean, InputFloat, InputInt, InputJson, InputText } from './inputs'

export const ALL_NODE_KINDS: NodeKind[] = [InputText, InputJson, InputInt, InputFloat, InputBoolean]
```

- [ ] **Step 3: 暂不改 catalog/registry**（本任务仅落地 kinds 文件；全量对齐在 Task 5）

- [ ] **Step 4: Commit（可选）**

```bash
git add services/agent-service/src/workflow/nodes/kinds/
git commit -m "refactor: add Input* NodeKinds"
```

---

### Task 3: 迁入 Agent / Tool / Output

**Files:**

- Create: `kinds/agent.ts`, `kinds/tool.ts`, `kinds/output.ts`
- Modify: `kinds/index.ts` — 追加到 `ALL_NODE_KINDS` 位置 6–8

**Interfaces:**

- Produces: `Agent`, `Tool`, `Output` NodeKinds（均非 fillable）

- [ ] **Step 1: `kinds/agent.ts`**

`def` 从 catalog Agent 条目原样复制。`execute` 从 `agent.node.ts` 整文件逻辑原样迁入（含隔离 memory 注释与 `AGENT_SYSTEM_PROMPT` import 路径：`../../../agents/agent-system-prompt` —— 相对 `kinds/` 多一层，注意改相对路径）。

- [ ] **Step 2: `kinds/tool.ts`**

`def` + `execute` 从 catalog / `tool.node.ts` 原样迁入。

- [ ] **Step 3: `kinds/output.ts`**

```ts
execute: async (inputs) => [inputs.value ?? null]
```

- [ ] **Step 4: 更新 `ALL_NODE_KINDS`**

在 InputBoolean 之后追加 `Agent, Tool, Output`。

- [ ] **Step 5: Commit（可选）**

```bash
git add services/agent-service/src/workflow/nodes/kinds/
git commit -m "refactor: add Agent/Tool/Output NodeKinds"
```

---

### Task 4: 迁入 TextCombine / TextTemplate / JsonGet / Switch / Note

**Files:**

- Create: `kinds/text-combine.ts`, `text-template.ts`, `json-get.ts`, `switch.ts`, `note.ts`
- Modify: `kinds/index.ts` — 追加位置 9–13，此时 `ALL_NODE_KINDS.length === 13`

**Interfaces:**

- Produces: 五个 utility NodeKinds；逻辑分别来自 `utility.node.ts` 对应函数

- [ ] **Step 1: 逐文件迁入**

每个文件：`defineNode({ def, execute })`，`def` 取自 catalog 同名条目，`execute` 取自：

- TextCombine → `executeTextCombineNode`
- TextTemplate → `executeTextTemplateNode`
- JsonGet → `executeJsonGetNode`
- Switch → `executeSwitchNode`
- Note → `executeNoteNode`

均 **不** 设 `fillable`。

- [ ] **Step 2: `ALL_NODE_KINDS` 凑齐 13 项**（顺序见 Global Constraints）

- [ ] **Step 3: Commit（可选）**

```bash
git add services/agent-service/src/workflow/nodes/kinds/
git commit -m "refactor: add remaining utility NodeKinds"
```

---

### Task 5: catalog / registry / fill-slots 改为派生 + 删除旧文件

**Files:**

- Modify: `services/agent-service/src/workflow/nodes/catalog.ts`
- Modify: `services/agent-service/src/workflow/nodes/registry.ts`
- Modify: `services/agent-service/src/workflow/graph/fill-slots.ts`
- Delete: `agent.node.ts`, `input.node.ts`, `output.node.ts`, `tool.node.ts`, `utility.node.ts`

**Interfaces:**

- Consumes: `ALL_NODE_KINDS`, `fillableClassTypes`, `fillValueTypeFor`
- Produces: 对外 `listNodeDefinitions` / `getNodeDefinition` / `knownClassTypes` / `getNodeExecutor` 签名不变

- [ ] **Step 1: 重写 `catalog.ts`**

```ts
import type { WorkflowNodeDefinition } from './comfy-schema'
import { ALL_NODE_KINDS } from './kinds'

export const NODE_DEFINITIONS: WorkflowNodeDefinition[] = ALL_NODE_KINDS.map((k) => k.def)

const byType = new Map(NODE_DEFINITIONS.map((d) => [d.class_type, d]))

export function getNodeDefinition(classType: string): WorkflowNodeDefinition | undefined {
  return byType.get(classType)
}

export function listNodeDefinitions(): WorkflowNodeDefinition[] {
  return [...NODE_DEFINITIONS]
}

export function knownClassTypes(): Set<string> {
  return new Set(NODE_DEFINITIONS.map((d) => d.class_type))
}
```

- [ ] **Step 2: 重写 `registry.ts`**

```ts
import { ALL_NODE_KINDS } from './kinds'
import type { NodeExecutor } from './exec-types'

export type { NodeExecContext, NodeExecutor } from './exec-types'

const EXECUTORS: Record<string, NodeExecutor> = Object.fromEntries(
  ALL_NODE_KINDS.map((k) => [k.def.class_type, k.execute]),
)

export function getNodeExecutor(classType: string): NodeExecutor | undefined {
  return EXECUTORS[classType]
}
```

- [ ] **Step 3: 改 `fill-slots.ts`**

- 删除本地 `INPUT_CLASS_TYPES` 与 `valueTypeFor` 硬编码分支。
- 顶部：`import { fillableClassTypes, fillValueTypeFor } from '../nodes/kinds'`
- `extractFillSlots` / `applyFills` 中：`fillableClassTypes().has(node.class_type)`
- `valueType`：`fillValueTypeFor(node.class_type) ?? 'string'`

- [ ] **Step 4: 删除五个旧 `*.node.ts`，确认无残留 import**

```bash
rg "agent\.node|input\.node|output\.node|tool\.node|utility\.node" \
  services/agent-service
```

Expected: 无匹配（或仅文档）。

- [ ] **Step 5: 跑对齐测试 + 相关回归**

```bash
cd <repo>/services/agent-service && \
  pnpm test -- test/workflow-node-kinds.test.ts \
    test/workflow-catalog.test.ts \
    test/workflow-graph.test.ts \
    test/workflow-fill-slots.test.ts \
    test/workflow-runner.test.ts
```

Expected: 全部 PASS

- [ ] **Step 6: Commit（可选）**

```bash
git add services/agent-service/src/workflow/nodes \
  services/agent-service/src/workflow/graph/fill-slots.ts \
  services/agent-service/test/workflow-node-kinds.test.ts
git commit -m "refactor: unify workflow node catalog and executors via NodeKind"
```

---

### Task 6: 文档一句 + 全量 agent-service workflow 测试

**Files:**

- Modify: `docs/architecture.md`（工作流图引擎小节，加一句「内置节点以 `NodeKind`/`ALL_NODE_KINDS` 为唯一源」）
- Modify: `docs/superpowers/specs/2026-08-13-workflow-node-kind-unify-design.md` 状态改为「已批准并实现」（若本任务完成时已落地）

- [ ] **Step 1: 更新 `docs/architecture.md` 工作流段**

在「工作流图引擎」相关段落追加一句：

> 内置节点以 `workflow/nodes/kinds` 的 `NodeKind`（`def` + `execute`）为唯一源；`object_info` 与 executor 均由其派生。

- [ ] **Step 2: 跑 agent-service 全部 workflow 相关测试**

```bash
cd <repo>/services/agent-service && \
  pnpm test -- test/workflow-
```

Expected: PASS

- [ ] **Step 3: Commit（可选）**

```bash
git add docs/architecture.md docs/superpowers/specs/2026-08-13-workflow-node-kind-unify-design.md
git commit -m "docs: note NodeKind as single source for workflow nodes"
```

---

## Spec coverage check

| Spec 要求                 | Task                |
| ------------------------- | ------------------- |
| `NodeKind` / `defineNode` | 1                   |
| `ALL_NODE_KINDS` 唯一清单 | 2–4 填满，5 派生    |
| catalog / registry 薄封装 | 5                   |
| fill-slots 用 fillable    | 5                   |
| 删除旧 `*.node.ts`        | 5                   |
| 对齐 + fillable 测试      | 1 写测，5 跑绿      |
| 零行为 / 顺序稳定         | Global + 各迁移任务 |
| architecture 一句         | 6                   |
| 不做新节点 / 插件 / 前端  | 全计划未包含        |

## Placeholder scan

无 TBD /「类似 Task N」占位；关键文件内容与命令已写明。

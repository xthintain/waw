# Workflow Canvas Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在「工作流」页用 Comfy 系 LiteGraph 提供模板新建/编辑画布，并支持画布内校验、提交 Run、节点进度着色与取消调试。

**Architecture:** `@comfyorg/litegraph` 负责网格/连线/交互；TS 适配层把本仓库 `object_info` 注册为节点类型，并做 `LGraph` ↔ `WorkflowPrompt`（含 `_meta.ui`）。编辑器壳挂在 `WorkflowTemplatesPanel` 的新建/编辑入口；Run 走现有 `workflowsApi` + `useWorkflowRunStore`，与 Chat Run Rail 共用会话活跃 Run。

**Tech Stack:** React 18 + Vite + TypeScript、`@comfyorg/litegraph@0.17.2`、`@waw/shared-types`、vitest、现有 gateway `/workflows/*` API。

**Spec:** `docs/superpowers/specs/2026-08-13-workflow-canvas-editor-design.md`

## Global Constraints

- 全链路 TypeScript；画布核用钉死版本 `@comfyorg/litegraph@0.17.2`（含 `@comfyorg/litegraph/style.css`）。
- **不改动**工具 Hub「工作流运行」页签（`PluginManager` / `WorkflowRunPanel` 可并存）。
- 画布 **必须**能 Run/调试：validate → createRun → 轮询 → 节点着色 → cancel；未保存模板也可 Run。
- Run 必绑 `sessionId`；创建后 `useWorkflowRunStore.setActiveRunId(sessionId, runId)`。
- 布局坐标：`WorkflowNode._meta.ui = { x, y }`；无坐标时打开编辑器自动排布一次。
- 提交 git 仅在用户明确要求时执行；计划中的 Commit 步骤视为可选检查点，默认跳过。

## File map

| Path                                                           | Responsibility                                         |
| -------------------------------------------------------------- | ------------------------------------------------------ |
| `packages/shared-types/src/index.ts`                           | `_meta.ui` 类型扩展                                    |
| `web/package.json`                                             | 依赖 `@comfyorg/litegraph@0.17.2`                      |
| `web/src/components/workflows/canvas/types.ts`                 | object_info 解析后的本地类型、编辑器 props             |
| `web/src/components/workflows/canvas/object-info.ts`           | 解析 `WorkflowObjectInfo` → 结构化节点定义             |
| `web/src/components/workflows/canvas/prompt-graph.ts`          | `graphToPrompt` / `promptToGraph` / `autoLayoutPrompt` |
| `web/src/components/workflows/canvas/node-registry.ts`         | `registerWorkflowNodes(info)` → LiteGraph              |
| `web/src/components/workflows/canvas/apply-run-progress.ts`    | Run 节点状态 → 画布着色                                |
| `web/src/components/workflows/canvas/LiteGraphHost.tsx`        | canvas 生命周期                                        |
| `web/src/components/workflows/canvas/run-debug-panel.tsx`      | 调试侧栏                                               |
| `web/src/components/workflows/canvas/editor-toolbar.tsx`       | 顶栏：会话/校验/运行/取消/保存                         |
| `web/src/components/workflows/canvas/WorkflowCanvasEditor.tsx` | 编辑器壳                                               |
| `web/src/components/workflows/canvas/index.ts`                 | 导出                                                   |
| `web/src/components/workflows/WorkflowTemplatesPanel.tsx`      | 新建→画布、卡片「编辑」、去掉默认 JSON 弹窗            |
| `web/test/workflow-prompt-graph.test.ts`                       | round-trip / layout                                    |
| `web/test/workflow-apply-run-progress.test.ts`                 | 着色映射                                               |
| `web/test/nav-pages.test.tsx` / 新建测                         | 入口按钮                                               |
| `docs/architecture.md`                                         | 一行更新画布能力                                       |

---

### Task 1: shared-types — `_meta.ui`

**Files:**

- Modify: `packages/shared-types/src/index.ts`（`WorkflowNode` 附近）
- Test: 随 Task 3 的 `prompt-graph` 测覆盖

**Interfaces:**

- Produces:

```ts
export interface WorkflowNodeUiMeta {
  x: number
  y: number
}

export interface WorkflowNode {
  class_type: string
  inputs: Record<string, WorkflowInputValue>
  _meta?: {
    title?: string
    ui?: WorkflowNodeUiMeta
  }
}
```

- [ ] **Step 1: 扩展 `WorkflowNode._meta`**

按上面接口改 `packages/shared-types/src/index.ts`，导出 `WorkflowNodeUiMeta`。

- [ ] **Step 2: 类型检查**

Run: `cd /home/xthintain/projects/webui-agent-workspace && pnpm --filter @waw/shared-types exec tsc --noEmit`  
（若该包无单独 script，则 `pnpm --filter @waw/web typecheck` 在后续任务再跑。）  
Expected: 无因该改动产生的错误。

- [ ] **Step 3:（可选）Commit**

```bash
git add packages/shared-types/src/index.ts
git commit -m "$(cat <<'EOF'
feat(types): allow workflow node canvas layout in _meta.ui

EOF
)"
```

---

### Task 2: 安装 LiteGraph 依赖

**Files:**

- Modify: `web/package.json` / lockfile

- [ ] **Step 1: 安装钉死版本**

Run:

```bash
cd /home/xthintain/projects/webui-agent-workspace && pnpm add @comfyorg/litegraph@0.17.2 --filter @waw/web
```

Expected: `web/package.json` 出现 `"@comfyorg/litegraph": "0.17.2"`（尽量精确版本）。

- [ ] **Step 2: 确认可解析类型与样式**

Run:

```bash
node -e "require.resolve('@comfyorg/litegraph/package.json')"
ls "$(pnpm --filter @waw/web exec node -e "console.log(require('path').dirname(require.resolve('@comfyorg/litegraph/package.json')))")" | head
```

Expected: 存在 `dist/litegraph.d.ts` 与 `dist/css/litegraph.css`（或 package exports 中的 `./style.css`）。

- [ ] **Step 3:（可选）Commit**

```bash
git add web/package.json pnpm-lock.yaml
git commit -m "$(cat <<'EOF'
chore(web): pin @comfyorg/litegraph 0.17.2 for canvas editor

EOF
)"
```

---

### Task 3: `object-info` 解析 + `prompt-graph`（纯函数，TDD）

**Files:**

- Create: `web/src/components/workflows/canvas/types.ts`
- Create: `web/src/components/workflows/canvas/object-info.ts`
- Create: `web/src/components/workflows/canvas/prompt-graph.ts`
- Test: `web/test/workflow-prompt-graph.test.ts`

**Interfaces:**

- Produces:

```ts
// types.ts
export type CanvasIoType = string // e.g. STRING, ANY, …

export interface CanvasNodeDef {
  classType: string
  displayName: string
  category: string
  description: string
  inputs: Array<{
    name: string
    type: CanvasIoType
    required: boolean
    default?: unknown
    options?: string[]
    multiline?: boolean
  }>
  outputs: Array<{ name: string; type: CanvasIoType }>
}

export type CanvasGraphModel = {
  /** 稳定 nodeId（与 WorkflowPrompt key 一致） */
  nodes: Array<{
    id: string
    classType: string
    title?: string
    x: number
    y: number
    /** 字面量 inputs；link 另存在 links */
    values: Record<string, unknown>
  }>
  /** dst 输入槽 ← src 输出槽 */
  links: Array<{
    srcId: string
    srcSlot: number // output index
    dstId: string
    dstField: string // input name
  }>
}

export function parseObjectInfo(
  info: import('@waw/shared-types').WorkflowObjectInfo,
): CanvasNodeDef[]
export function autoLayoutPrompt(
  prompt: import('@waw/shared-types').WorkflowPrompt,
): import('@waw/shared-types').WorkflowPrompt
export function promptToModel(
  prompt: import('@waw/shared-types').WorkflowPrompt,
  defs: CanvasNodeDef[],
): CanvasGraphModel
export function modelToPrompt(model: CanvasGraphModel): import('@waw/shared-types').WorkflowPrompt
```

说明：LiteGraph 实例与 model 的同步放在 Task 5；本任务只测 **prompt ↔ model ↔ layout**，避免单测依赖 canvas DOM。

- [ ] **Step 1: 写失败测试**

`web/test/workflow-prompt-graph.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import type { WorkflowObjectInfo, WorkflowPrompt } from '@waw/shared-types'
import {
  autoLayoutPrompt,
  modelToPrompt,
  parseObjectInfo,
  promptToModel,
} from '../src/components/workflows/canvas/prompt-graph'
// parseObjectInfo 若放在 object-info.ts，改 import 路径

const SAMPLE_INFO = {
  InputText: {
    class_type: 'InputText',
    display_name: 'Input Text',
    category: 'input',
    description: '',
    input: { required: { text: ['STRING', { default: '' }] }, optional: {} },
    output: ['STRING'],
    output_name: ['text'],
  },
  Agent: {
    class_type: 'Agent',
    display_name: 'Agent',
    category: 'agent',
    description: '',
    input: { required: { prompt: ['STRING', {}] }, optional: {} },
    output: ['AGENT_REPLY'],
    output_name: ['reply'],
  },
  Output: {
    class_type: 'Output',
    display_name: 'Output',
    category: 'output',
    description: '',
    input: { required: { value: ['ANY', {}] }, optional: {} },
    output: [],
    output_name: [],
  },
} as unknown as WorkflowObjectInfo

const SAMPLE_PROMPT: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: '你好' } },
  '2': { class_type: 'Agent', inputs: { prompt: ['1', 0] } },
  '3': { class_type: 'Output', inputs: { value: ['2', 0] } },
}

describe('prompt-graph', () => {
  it('parseObjectInfo 抽出 inputs/outputs', () => {
    const defs = parseObjectInfo(SAMPLE_INFO)
    expect(defs.find((d) => d.classType === 'Agent')?.inputs[0]?.name).toBe('prompt')
    expect(defs.find((d) => d.classType === 'Agent')?.outputs[0]?.type).toBe('AGENT_REPLY')
  })

  it('prompt ↔ model round-trip 保留 link 与字面量', () => {
    const defs = parseObjectInfo(SAMPLE_INFO)
    const model = promptToModel(SAMPLE_PROMPT, defs)
    const back = modelToPrompt(model)
    expect(back['1']?.inputs.text).toBe('你好')
    expect(back['2']?.inputs.prompt).toEqual(['1', 0])
    expect(back['3']?.inputs.value).toEqual(['2', 0])
  })

  it('autoLayoutPrompt 为无 ui 节点写入坐标', () => {
    const laid = autoLayoutPrompt(SAMPLE_PROMPT)
    expect(typeof laid['1']?._meta?.ui?.x).toBe('number')
    expect(typeof laid['2']?._meta?.ui?.y).toBe('number')
  })
})
```

- [ ] **Step 2: 跑测确认失败**

Run: `cd /home/xthintain/projects/webui-agent-workspace/web && pnpm test -- test/workflow-prompt-graph.test.ts`  
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `object-info.ts` / `types.ts` / `prompt-graph.ts`**

要点：

- `parseObjectInfo`：读 `input.required` / `input.optional` 的 `[TYPE, extra?]`；`output` + `output_name`。
- `promptToModel`：识别 `Array.isArray(v) && v.length===2 && typeof v[0]==='string' && typeof v[1]==='number'` 为 link。
- `modelToPrompt`：links 写回对应 `inputs[field]`；`values` 写字面量；带上 `_meta.ui` / `title`。
- `autoLayoutPrompt`：按「被引用层」分层，层内纵向间距 ~100，层间距 ~220；已有 `ui` 的节点保留。

- [ ] **Step 4: 跑测通过**

Run: `cd .../web && pnpm test -- test/workflow-prompt-graph.test.ts`  
Expected: PASS。

- [ ] **Step 5:（可选）Commit**

```bash
git add web/src/components/workflows/canvas/types.ts \
  web/src/components/workflows/canvas/object-info.ts \
  web/src/components/workflows/canvas/prompt-graph.ts \
  web/test/workflow-prompt-graph.test.ts
git commit -m "$(cat <<'EOF'
feat(web): add workflow prompt↔model adapters for canvas

EOF
)"
```

---

### Task 4: `apply-run-progress`（TDD）

**Files:**

- Create: `web/src/components/workflows/canvas/apply-run-progress.ts`
- Test: `web/test/workflow-apply-run-progress.test.ts`

**Interfaces:**

```ts
export type CanvasNodeRunTone = 'idle' | 'pending' | 'running' | 'completed' | 'failed' | 'skipped'

export function toneForNodeStatus(
  status: import('@waw/shared-types').WorkflowNodeRunStatus | undefined,
): CanvasNodeRunTone

/** 返回 nodeId → tone；无进度时全部 idle */
export function mapRunProgressTones(
  promptNodeIds: string[],
  nodes: import('@waw/shared-types').WorkflowNodeProgress[] | undefined,
): Record<string, CanvasNodeRunTone>

export const RUN_TONE_COLORS: Record<CanvasNodeRunTone, { color: string; bgcolor: string }>
```

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from 'vitest'
import {
  mapRunProgressTones,
  toneForNodeStatus,
} from '../src/components/workflows/canvas/apply-run-progress'

describe('apply-run-progress', () => {
  it('toneForNodeStatus', () => {
    expect(toneForNodeStatus('running')).toBe('running')
    expect(toneForNodeStatus(undefined)).toBe('idle')
  })

  it('mapRunProgressTones', () => {
    const m = mapRunProgressTones(
      ['1', '2', '3'],
      [
        { id: '1', classType: 'InputText', status: 'completed' },
        { id: '2', classType: 'Agent', status: 'running' },
      ],
    )
    expect(m['1']).toBe('completed')
    expect(m['2']).toBe('running')
    expect(m['3']).toBe('idle')
  })
})
```

- [ ] **Step 2: 跑测失败 → 实现 → 跑通**

Run: `pnpm test -- test/workflow-apply-run-progress.test.ts`

颜色建议（画布节点 `color`/`bgcolor`）：

- idle: 默认（空字符串表示不覆盖）
- pending: `#6b7280` / `#374151`
- running: `#c45c26` / `#5c3a1e`
- completed: `#5c7a3a` / `#2f3d1f`
- failed: `#b42318` / `#4a1510`
- skipped: `#6e5f52` / `#3a322c`

- [ ] **Step 3:（可选）Commit**

---

### Task 5: `node-registry` + LiteGraph model 同步

**Files:**

- Create: `web/src/components/workflows/canvas/node-registry.ts`
- Create: `web/src/components/workflows/canvas/graph-sync.ts`
- Modify: 可在 `prompt-graph` 旁加注释说明 LiteGraph 层只经 `graph-sync`

**Interfaces:**

```ts
import type { LGraph } from '@comfyorg/litegraph'
import type { CanvasGraphModel, CanvasNodeDef } from './types'

/** 幂等：先 clearRegisteredTypes 中我们加的前缀，再注册 `waw/${classType}` */
export function registerWorkflowNodes(defs: CanvasNodeDef[]): void

export function modelToLGraph(model: CanvasGraphModel, graph: LGraph): void
export function lgraphToModel(graph: LGraph): CanvasGraphModel
```

实现约定：

- 节点 `type` = `waw/${classType}`；`LGraphNode` 子类在构造里 `addInput`/`addOutput`/`addWidget`（STRING→text，BOOLEAN→toggle，INT/FLOAT→number，有 options→combo）。
- 每个节点 `properties.wawId = promptNodeId`（string）；新建节点时用递增数字字符串（扫现有 max+1）。
- Link：`node.connect(srcSlot, dstNode, dstSlotIndex)`；`lgraphToModel` 从 `graph.links` + slot names 还原 `dstField`。
- Widget 值写入 `values[field]`；被 link 占用的 input 不以 widget 为准。

- [ ] **Step 1: 实现 `registerWorkflowNodes` + `graph-sync`**

- [ ] **Step 2: 增加 round-trip 测（不挂 canvas）**

在 `workflow-prompt-graph.test.ts` 追加（若 LGraph 可在 node 环境实例化）：

```ts
import { LGraph } from '@comfyorg/litegraph'
import { registerWorkflowNodes } from '../src/components/workflows/canvas/node-registry'
import { lgraphToModel, modelToLGraph } from '../src/components/workflows/canvas/graph-sync'

it('model ↔ LGraph round-trip', () => {
  const defs = parseObjectInfo(SAMPLE_INFO)
  registerWorkflowNodes(defs)
  const model = promptToModel(SAMPLE_PROMPT, defs)
  const g = new LGraph()
  modelToLGraph(model, g)
  const back = lgraphToModel(g)
  expect(modelToPrompt(back)['2']?.inputs.prompt).toEqual(['1', 0])
})
```

若 jsdom 下 LGraph 构造失败：将该测标为条件跳过并在手工验收覆盖；但优先修到可跑（通常纯 `LGraph` 无需 DOM）。

- [ ] **Step 3: 跑测**

Run: `pnpm test -- test/workflow-prompt-graph.test.ts`

- [ ] **Step 4:（可选）Commit**

---

### Task 6: `LiteGraphHost` + 着色 API

**Files:**

- Create: `web/src/components/workflows/canvas/LiteGraphHost.tsx`

**Interfaces:**

```tsx
export type LiteGraphHostHandle = {
  getModel: () => CanvasGraphModel
  setModel: (model: CanvasGraphModel) => void
  applyTones: (tones: Record<string, CanvasNodeRunTone>) => void
  fitView: () => void
}

export function LiteGraphHost(props: {
  defs: CanvasNodeDef[]
  initialModel: CanvasGraphModel
  locked?: boolean // Run 进行中 true：禁止改图（或仅警告；本版直接 lock）
  onModelChange?: () => void
}): React.ForwardRefExoticComponent<… & React.RefAttributes<LiteGraphHostHandle>>
```

- [ ] **Step 1: 实现 Host**

```tsx
// 结构要点
import '@comfyorg/litegraph/style.css'
import { LGraph, LGraphCanvas } from '@comfyorg/litegraph'
// useImperativeHandle + useEffect:
// 1) registerWorkflowNodes(defs)
// 2) graph = new LGraph(); canvas = new LGraphCanvas(canvasEl, graph)
// 3) modelToLGraph(initialModel, graph); graph.setDirtyCanvas(true, true)
// 4) ResizeObserver → canvas.resize()
// 5) cleanup: graph.clear(); 解绑事件
```

`applyTones`：按 `properties.wawId` 找节点，设 `node.color` / `node.bgcolor`（idle 则清掉自定义色）。

- [ ] **Step 2: 手工烟测**（实现 Task 8 后一起做也可）

- [ ] **Step 3:（可选）Commit**

---

### Task 7: Toolbar + Run 调试面板

**Files:**

- Create: `web/src/components/workflows/canvas/editor-toolbar.tsx`
- Create: `web/src/components/workflows/canvas/run-debug-panel.tsx`

**Interfaces:**

```tsx
export function EditorToolbar(props: {
  mode: 'create' | 'edit'
  name: string
  description: string
  sessionId: string
  sessions: Array<{ id: string; title: string }>
  busy: boolean
  runActive: boolean
  onChangeName: (v: string) => void
  onChangeDescription: (v: string) => void
  onChangeSessionId: (v: string) => void
  onBack: () => void
  onValidate: () => void
  onRun: () => void
  onCancelRun: () => void
  onSave: () => void
  onToggleJson: () => void
}): JSX.Element

export function RunDebugPanel(props: {
  run: import('@waw/shared-types').WorkflowRunSummary | null
  info: string | null
  err: string | null
}): JSX.Element
```

- [ ] **Step 1: 实现 Toolbar**（暖色 `ui-btn-*`；含「校验 / 运行 / 取消 / 保存」）

- [ ] **Step 2: 实现 RunDebugPanel**（status、progress done/total、currentNodeId、error、outputs JSON `<pre>`）

- [ ] **Step 3:（可选）Commit**

---

### Task 8: `WorkflowCanvasEditor` 壳（保存 + Run 轮询）

**Files:**

- Create: `web/src/components/workflows/canvas/WorkflowCanvasEditor.tsx`
- Create: `web/src/components/workflows/canvas/index.ts`

**Interfaces:**

```tsx
export function WorkflowCanvasEditor(props: {
  mode: 'create' | 'edit'
  template?: import('@waw/shared-types').WorkflowTemplate | null
  onClose: (didSave: boolean) => void
}): JSX.Element
```

行为：

1. mount：`workflowsApi.objectInfo()` → `parseObjectInfo` → `registerWorkflowNodes`；  
   `prompt = template?.prompt ?? SAMPLE_MINIMAL`；若缺 ui → `autoLayoutPrompt`；`promptToModel`。
2. 会话：`useUiStore.activeSessionId` 默认；`workspaceApi.listSessions()` 填下拉。
3. **校验**：`modelToPrompt(host.getModel())` → `validate`。
4. **保存**：名称非空；create / `updateTemplate(id, { name, description, prompt })`；成功 toast/info，**不强制关闭**。
5. **运行**：校验通过 → `createRun` → `setActiveRunId` → `setInterval` 500–1000ms `getRun`；`mapRunProgressTones` + `host.applyTones`；`locked=true` 直至终态。
6. **取消**：`cancelRun`。
7. 高级 JSON：textarea +「应用」→ `promptToModel` → `host.setModel`。
8. 返回：若 dirty，`window.confirm`。

最小样例 prompt（与现有一致）：

```json
{
  "1": { "class_type": "InputText", "inputs": { "text": "你好" } },
  "2": { "class_type": "Agent", "inputs": { "prompt": ["1", 0] } },
  "3": { "class_type": "Output", "inputs": { "value": ["2", 0] } }
}
```

- [ ] **Step 1: 实现 Editor + `index.ts` 导出**

- [ ] **Step 2: `pnpm --filter @waw/web typecheck`**  
      Expected: PASS（或仅剩无关错误）。

- [ ] **Step 3:（可选）Commit**

---

### Task 9: 接到模板列表「新建 / 编辑」

**Files:**

- Modify: `web/src/components/workflows/WorkflowTemplatesPanel.tsx`
- Test: `web/test/nav-pages.test.tsx`（扩展 WorkflowsPage）或新建 `web/test/workflow-canvas-entry.test.tsx`

- [ ] **Step 1: 状态**

```ts
type EditorState =
  | { open: false }
  | { open: true; mode: 'create' }
  | { open: true; mode: 'edit'; template: WorkflowTemplate }
```

- 「新建模板」按钮与虚线卡片：`setEditor({ open: true, mode: 'create' })`；**移除**默认 JSON modal（或移入编辑器高级区，不再单独弹窗）。
- 卡片操作区在「运行」「删除」旁加：

```tsx
<button
  type="button"
  className="ui-btn-ghost flex-1"
  onClick={() => setEditor({ open: true, mode: 'edit', template: t })}
>
  编辑
</button>
```

- `editor.open` 时整页渲染：

```tsx
if (editor.open) {
  return (
    <WorkflowCanvasEditor
      mode={editor.mode}
      template={editor.mode === 'edit' ? editor.template : null}
      onClose={async (didSave) => {
        setEditor({ open: false })
        if (didSave) await refresh()
      }}
    />
  )
}
```

- [ ] **Step 2: 测试入口**

```ts
it('模板卡片有编辑按钮；新建进入画布壳', async () => {
  // mock listTemplates / objectInfo
  // 点击「新建模板」→ 出现「运行」或「保存」按钮文案（EditorToolbar）
  // 若有模板数据，出现「编辑」
})
```

- [ ] **Step 3: 跑 `pnpm test -- test/nav-pages.test.tsx test/workflow-canvas-entry.test.tsx test/workflow-prompt-graph.test.ts test/workflow-apply-run-progress.test.ts`**

Expected: PASS。

- [ ] **Step 4:（可选）Commit**

---

### Task 10: 文档与手工验收

**Files:**

- Modify: `docs/architecture.md`（工作流段落「画布 UI 后续」→ 简述 LiteGraph 模板编辑+画布 Run）

- [ ] **Step 1: 更新 architecture 一行**

- [ ] **Step 2: 手工验收清单（对照 spec §7.2）**

- [ ] 新建画图 → 校验 → 选会话 → 运行 → 节点着色 → 终态
- [ ] 运行中取消
- [ ] 未保存可 Run；保存后坐标保留
- [ ] 无 `_meta.ui` 的模板可编辑
- [ ] 同 session 聊天页 Run Rail 可见
- [ ] 工具 Hub「工作流运行」仍可用

- [ ] **Step 3:（可选）Commit docs**

---

## Spec coverage checklist

| Spec 项                   | Task                                |
| ------------------------- | ----------------------------------- |
| LiteGraph + TS            | 2, 5, 6                             |
| 新建/编辑入口             | 9                                   |
| `_meta.ui` / 自动排布     | 1, 3                                |
| object_info 节点库        | 3, 5, 8                             |
| 完整编辑（多选等）        | LiteGraph 内建，Host 启用默认交互   |
| 保存 create/patch         | 8, 9                                |
| 画布内 Run/轮询/取消/着色 | 4, 7, 8                             |
| `useWorkflowRunStore`     | 8                                   |
| 高级 JSON                 | 8                                   |
| 不改工具 Hub              | 全局约束 / 无 Task 改 PluginManager |
| architecture 更新         | 10                                  |

## Placeholder scan

无 TBD；LiteGraph DOM 单测若环境失败已写明回退策略。

---

**Plan complete and saved to `docs/superpowers/plans/2026-08-13-workflow-canvas-editor.md`.**

两种执行方式：

1. **Subagent-Driven（推荐）** — 每任务新开子代理，任务间复查
2. **Inline Execution** — 本会话按计划连续做，关键检查点停顿

要哪种？

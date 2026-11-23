/**
 * The built-in template behind design-tree's 「并行实现」 button.
 *
 * The graph is fixed and visible. The variable part — which leaves exist, in
 * what order, with which prompts — arrives in the InputJson spec. AgentDag owns
 * the dynamic scheduling; the graph owns the run's identity, outputs and the
 * final assertion that turns `result.ok === false` into a failed WorkflowRun.
 *
 * `notify: 'none'` is deliberate: this run belongs to the design pane, not to
 * the conversation. It must never wake the chat or queue a message into it.
 */
import type { WorkflowPrompt, WorkflowResources } from './types.js'
import type { BuiltinWorkflowTemplate } from './builtin-templates.js'

export const DESIGN_PARALLEL_TEMPLATE_ID = 'design-parallel'

const RESOURCES: WorkflowResources = {
  timeoutSec: 7200,
  maxConcurrent: 0,
  notify: 'none',
  network: 'allow',
}

function designParallelGraph(): WorkflowPrompt {
  return {
    '1': {
      class_type: 'InputJson',
      inputs: { value: { version: 1, context: '', units: [] } },
      _meta: { title: '单元规格' },
    },
    '2': {
      class_type: 'InputText',
      inputs: { text: '' },
      _meta: { title: '实现 system' },
    },
    '3': {
      class_type: 'InputText',
      inputs: { text: '' },
      _meta: { title: '集成规则' },
    },
    '4': {
      class_type: 'InputText',
      inputs: { text: '' },
      _meta: { title: '集成 system' },
    },
    '5': {
      class_type: 'AgentDag',
      inputs: {
        spec: ['1', 0],
        system: ['2', 0],
        integration_prompt: ['3', 0],
        integration_system: ['4', 0],
        deny_tools: ['workflow::*', 'cmd::design::*', 'cmd::scheduler', 'cmd::subagent'],
      },
      _meta: { title: '并行 DAG' },
    },
    '6': {
      class_type: 'Output',
      inputs: { key: 'report', value: ['5', 1] },
      _meta: { title: '报告' },
    },
    '7': {
      class_type: 'Output',
      inputs: { key: 'result', value: ['5', 0] },
      _meta: { title: '结果' },
    },
    '8': {
      class_type: 'JsonGet',
      inputs: { value: ['5', 0], path: 'ok' },
      _meta: { title: 'ok' },
    },
    '9': {
      class_type: 'Assert',
      inputs: {
        condition: ['8', 0],
        message: ['5', 2],
        after: [
          ['6', 0],
          ['7', 0],
        ],
      },
      _meta: { title: '失败断言' },
    },
  }
}

export const DESIGN_PARALLEL_TEMPLATE: BuiltinWorkflowTemplate = {
  id: DESIGN_PARALLEL_TEMPLATE_ID,
  name: '并行实现（设计树）',
  description:
    '由设计树「并行实现」按钮触发：按依赖并行实现叶子节点，全部完成后集成并跑测试；失败会让任务面板显示 failed。',
  prompt: designParallelGraph(),
  resources: RESOURCES,
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
  builtin: true,
  trigger: 'design-tree',
  locked: true,
}

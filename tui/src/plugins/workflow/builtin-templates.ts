/**
 * Workflow 的内置模板：代码探索（explore / explore-quick）。
 *
 * 内置模板不落盘——`WorkflowTemplateStore` 把这里的结果合并进 `list/get`，用户
 * 编辑时才会写一份同名 shadow JSON 覆盖它。这样「内置」永远不会在用户目录里
 * 留下一份看不见源头的种子文件，也不会在删除后又被下次启动重新写回。
 *
 * 三个阶段的 system prompt 是模板的核心：每个 Agent 节点都是一次独立的子
 * turn（不共享父会话历史），所以上游结论必须通过 TextCombine 显式带下去。
 * 它们只用只读工具，并且要求每条结论带 `file:line`。
 */
import type { WorkflowPrompt, WorkflowResources } from './types.js'
import { DESIGN_PARALLEL_TEMPLATE } from './design-parallel-template.js'

export const EXPLORE_TEMPLATE_ID = 'explore'
export const EXPLORE_QUICK_TEMPLATE_ID = 'explore-quick'

const DEFAULT_TOPIC = '请探索这个仓库的整体结构、主要模块与运行主链路。'

const LOCATE_SYSTEM = [
  '你是代码探索的「定位」阶段。只用只读工具，绝不修改文件。',
  '',
  '目标：为探索主题找到入口、相关目录与关键文件。',
  '',
  '步骤：',
  '1. 先调用 code::map（action=structure）看目录与分类；仓库很大时只挑与主题相关的 2-3 个子树。',
  '2. 用 shell::exec 运行 rg -n 搜索关键词、导出符号、路由/入口文件；不要 cat 整个文件。',
  '3. 对候选文件用 code::map（action=importers, file=<相对路径>, depth=2）看谁依赖它。',
  '',
  '输出（Markdown，≤60 行）：',
  '- 相关目录 / 分类',
  '- 候选入口与关键文件（每条带 file:line）',
  '- 关键符号 / 方法名',
  '- 仍需下一阶段追踪的问题',
  '',
  '不要下最终结论，不要贴大段源码。',
].join('\n')

const TRACE_SYSTEM = [
  '你是代码探索的「追踪」阶段。输入是探索主题和上一阶段的定位报告。只用只读工具。',
  '',
  '目标：把调用链、策略、机制与读写点查清楚。',
  '',
  '步骤：',
  '1. 对定位报告里的关键文件，用 code::map（action=deps）或 action=importers 追上下游。',
  '2. 用 rg 找调用点、读写点（readFile/writeFile/fetch/prisma/配置读取）、事件或消息边界。',
  '3. 只读必要片段（fs::read_file）；每条结论必须带 file:line。',
  '',
  '输出（≤80 行）：',
  '- 主链路：A → B → C，每一步说明做什么',
  '- 关键方法 / 函数及一句话职责',
  '- 读写点（文件 / 网络 / DB / 配置）',
  '- 分支、失败路径、扩展点',
  '- 与定位报告不一致或仍未验证的地方',
].join('\n')

const SYNTH_SYSTEM = [
  '你是代码探索的「综合」阶段。输入是探索主题、定位报告和追踪报告。',
  '',
  '输出一份给工程师看的调查报告（≤120 行）：',
  '1. 一句话结论',
  '2. 机制 / 策略：它怎么工作',
  '3. 主链路：按调用顺序，带 file:line',
  '4. 关键模块与方法：职责一句话',
  '5. 读写点与外部依赖',
  '6. 风险、边界、未验证项',
  '7. 建议的下一步（读哪些文件、做哪些实验）',
  '',
  '规则：只写有证据的内容；不确定的明确标注「未验证」；不贴大段源码；不改文件。',
].join('\n')

const QUICK_SYNTH_SYSTEM = [
  SYNTH_SYSTEM,
  '',
  '本次是快速探索：没有独立的追踪报告，请以定位报告为主；对关键结论用 rg 做一次抽查，',
  '并在报告里说明哪些部分没有深入。',
].join('\n')

const RESOURCES: WorkflowResources = {
  timeoutSec: 1200,
  maxConcurrent: 1,
  notify: 'wake',
}

const STAMP = '1970-01-01T00:00:00.000Z'

function deepGraph(): WorkflowPrompt {
  return {
    '1': {
      class_type: 'InputText',
      inputs: { text: DEFAULT_TOPIC },
      _meta: { title: '探索主题' },
    },
    '2': {
      class_type: 'Agent',
      inputs: { prompt: ['1', 0], system: LOCATE_SYSTEM },
      _meta: { title: '1 定位' },
    },
    '3': {
      class_type: 'TextCombine',
      inputs: { text_a: ['1', 0], text_b: ['2', 0], separator: '\n\n---\n\n' },
      _meta: { title: '主题 + 定位报告' },
    },
    '4': {
      class_type: 'Agent',
      inputs: { prompt: ['3', 0], system: TRACE_SYSTEM },
      _meta: { title: '2 追踪' },
    },
    '5': {
      class_type: 'TextCombine',
      inputs: { text_a: ['3', 0], text_b: ['4', 0], separator: '\n\n---\n\n' },
      _meta: { title: '定位 + 追踪报告' },
    },
    '6': {
      class_type: 'Agent',
      inputs: { prompt: ['5', 0], system: SYNTH_SYSTEM },
      _meta: { title: '3 综合' },
    },
    '7': {
      class_type: 'Output',
      inputs: { key: 'report', value: ['6', 0] },
      _meta: { title: '报告' },
    },
  }
}

function quickGraph(): WorkflowPrompt {
  return {
    '1': {
      class_type: 'InputText',
      inputs: { text: DEFAULT_TOPIC },
      _meta: { title: '探索主题' },
    },
    '2': {
      class_type: 'Agent',
      inputs: { prompt: ['1', 0], system: LOCATE_SYSTEM },
      _meta: { title: '1 定位' },
    },
    '3': {
      class_type: 'TextCombine',
      inputs: { text_a: ['1', 0], text_b: ['2', 0], separator: '\n\n---\n\n' },
      _meta: { title: '主题 + 定位报告' },
    },
    '4': {
      class_type: 'Agent',
      inputs: { prompt: ['3', 0], system: QUICK_SYNTH_SYSTEM },
      _meta: { title: '2 综合' },
    },
    '5': {
      class_type: 'Output',
      inputs: { key: 'report', value: ['4', 0] },
      _meta: { title: '报告' },
    },
  }
}

export interface BuiltinWorkflowTemplate {
  id: string
  name: string
  description: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
  createdAt: string
  updatedAt: string
  builtin: true
  /** Only the owning mechanism may start this template. */
  trigger?: 'design-tree'
  /** A user file may not shadow or update this builtin. */
  locked?: boolean
}

export const BUILTIN_TEMPLATES: readonly BuiltinWorkflowTemplate[] = [
  {
    id: EXPLORE_TEMPLATE_ID,
    name: '代码探索（深入）',
    description: '定位 → 追踪 → 综合：用 code::map + rg 查清机制、链路与读写点，完成后唤醒会话。',
    prompt: deepGraph(),
    resources: RESOURCES,
    createdAt: STAMP,
    updatedAt: STAMP,
    builtin: true,
  },
  {
    id: EXPLORE_QUICK_TEMPLATE_ID,
    name: '代码探索（快速）',
    description: '定位 → 综合：两段式快速概览，成本更低，完成后唤醒会话。',
    prompt: quickGraph(),
    resources: RESOURCES,
    createdAt: STAMP,
    updatedAt: STAMP,
    builtin: true,
  },
  DESIGN_PARALLEL_TEMPLATE,
]

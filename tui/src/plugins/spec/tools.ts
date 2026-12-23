/**
 * `spec::*` — one tool per capability, not one write tool with an artifact switch.
 *
 * The model's job changes with the stage: writing a spec is not writing contracts,
 * and a single `write { artifact }` made every method book a separate read the
 * model could forget. Each capability here:
 *
 *   1. writes (or checks) exactly one artifact, and
 *   2. carries its own method book — the same `<skillsDir>/waw-spec-<book>/SKILL.md`
 *      `skill::read` serves — at the top of the tool RESULT.
 *
 * `spec::index` / `spec::read` stay generic because they are navigation, not
 * capabilities: reading one section of any artifact does not have a method.
 */
import { getRemoteWorkspace } from '../../agent/session-workspace.js'
import { jsonResult, rustOnlyResult, textResult } from '../../agent/tools/_result.js'
import type { CallToolResult, ToolContext, ToolDefinition, ToolHandler } from '../../agent/types.js'
import type { SpecService } from './service.js'
import type { SpecStage } from './store.js'

/** The method book each capability carries. */
export const SPEC_BOOK_BY_TOOL = {
  'spec::new': 'waw-spec-specify',
  'spec::specify': 'waw-spec-specify',
  'spec::clarify': 'waw-spec-clarify',
  'spec::plan': 'waw-spec-plan',
  'spec::research': 'waw-spec-research',
  'spec::data-model': 'waw-spec-data-model',
  'spec::contracts': 'waw-spec-contracts',
  'spec::quickstart': 'waw-spec-quickstart',
  'spec::tasks': 'waw-spec-tasks',
  'spec::tests': 'waw-spec-tests',
  'spec::analyze': 'waw-spec-analyze',
  'spec::checklist': 'waw-spec-checklist',
  'spec::implement': 'waw-spec-implement',
  'spec::verify': 'waw-spec-verify',
  'spec::constitution': 'waw-spec-constitution',
} as const

export type SpecCapabilityTool = keyof typeof SPEC_BOOK_BY_TOOL

export const SPEC_TOOL_NAMES = [
  'spec::index',
  'spec::read',
  ...(Object.keys(SPEC_BOOK_BY_TOOL) as SpecCapabilityTool[]),
] as const

/** What the plugin hands the tools: a service per conversation root, and books. */
export interface SpecToolDeps {
  /** The service for the conversation's own LOCAL root, or a refusal. */
  serviceFor(ctx: ToolContext): { ok: true; service: SpecService } | { ok: false; error: string }
  /** SKILL.md text for a book id, or null when the book is absent. */
  method(id: string): string | null
}

function fail(error: string): CallToolResult {
  return textResult(`spec: ${error}`, true)
}

function writeSchema(
  extra: Record<string, unknown> = {},
  requiresFeature = true,
): ToolDefinition['inputSchema'] {
  return {
    type: 'object',
    properties: {
      feature: { type: 'string', description: 'feature id（形如 001-my-feature）' },
      section: { type: 'string', description: 'replace 要替换的分节锚点（省略时追加/覆盖）' },
      content: { type: 'string', description: 'Markdown 正文' },
      mode: {
        type: 'string',
        enum: ['replace', 'append', 'overwrite'],
        description: 'replace 换一节、append 追加到文末、overwrite 整篇覆盖（首次写用 overwrite）',
      },
      ...extra,
    },
    required: requiresFeature ? ['feature', 'content'] : ['content'],
  }
}

export function specTools(deps: SpecToolDeps): Array<[ToolDefinition, ToolHandler]> {
  function methodText(tool: SpecCapabilityTool): string {
    const id = SPEC_BOOK_BY_TOOL[tool]
    const body = deps.method(id)
    return body
      ? `## 方法书：${id}\n\n${body.trim()}`
      : `## 方法书：${id}\n\n（未找到 ${id}/SKILL.md；按当前产物与仓库规则推进，可用 skill::read 检查。）`
  }

  /** Capability result: method book first, then the operation's own JSON. */
  function withMethod(tool: SpecCapabilityTool, value: unknown, isError = false): CallToolResult {
    return {
      content: [
        { type: 'text' as const, text: methodText(tool) },
        { type: 'text' as const, text: JSON.stringify(value, null, 2) },
      ],
      isError,
    }
  }

  function service(
    ctx: ToolContext,
  ): { ok: true; service: SpecService } | { ok: false; error: string } {
    return deps.serviceFor(ctx)
  }

  function writeArgs(args: Record<string, unknown>): {
    feature?: string
    section?: string
    content: string
    mode?: 'replace' | 'append' | 'overwrite'
  } {
    const mode =
      args.mode === 'replace' || args.mode === 'append' || args.mode === 'overwrite'
        ? args.mode
        : undefined
    return {
      ...(typeof args.feature === 'string' ? { feature: args.feature } : {}),
      ...(typeof args.section === 'string' ? { section: args.section } : {}),
      content: String(args.content ?? ''),
      ...(mode ? { mode } : {}),
    }
  }

  const index: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::index',
      category: 'cmd',
      description:
        '规格索引（spec-kit）：列出 specs/ 下的 feature 与其产物（spec/plan/research/data-model/quickstart/contracts/tests/tasks/checklist/verify），每项只给 id、标题、token 量与分节锚点——不返回正文。feature 省略时给工作区总览。',
      inputSchema: {
        type: 'object',
        properties: {
          feature: {
            type: 'string',
            description: 'feature id（形如 001-my-feature）；省略则列出全部 feature',
          },
        },
        required: [],
      },
      usage:
        '规格索引：看有哪些 feature、每个产物的体量与分节。要内容用 spec::read 按 section 读。',
      source: 'builtin',
    },
    async (args, ctx): Promise<CallToolResult> => {
      if (!getRemoteWorkspace(ctx.sessionId)) return rustOnlyResult('spec::index')
      const svc = service(ctx)
      if (!svc.ok) return fail(svc.error)
      const feature = typeof args.feature === 'string' ? args.feature : undefined
      const result = await svc.service.index(feature)
      return result.ok ? jsonResult(result) : fail(result.error)
    },
  ]

  const read: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::read',
      category: 'cmd',
      description:
        '读规格产物的一节：feature（或 constitution）+ artifact（spec|plan|research|data-model|quickstart|tasks|tests|checklist|verify|contracts|constitution）+ section（spec::index 给的锚点）。contracts 要再给 file。不给 section 时返回全文（受 maxChars 限制），超过时用返回的 nextOffset 续读。',
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', description: 'feature id；读 constitution 时可省略' },
          artifact: {
            type: 'string',
            description:
              'spec（默认）| plan | research | data-model | quickstart | tasks | tests | checklist | verify | contracts | constitution',
          },
          file: { type: 'string', description: 'artifact=contracts 时的文件名，如 http-api.md' },
          section: { type: 'string', description: '分节锚点（不带 #），省略读整篇' },
          offset: { type: 'number', description: '从此字符位置续读（用上次的 nextOffset）' },
          maxChars: { type: 'number', description: '本次最多返回字符数，默认 32000，上限 64000' },
        },
        required: [],
      },
      usage: '读规格的一节。先 spec::index 拿锚点，别整篇读。truncated=true 时用 nextOffset 续。',
      source: 'builtin',
    },
    async (args, ctx): Promise<CallToolResult> => {
      if (!getRemoteWorkspace(ctx.sessionId)) return rustOnlyResult('spec::read')
      const svc = service(ctx)
      if (!svc.ok) return fail(svc.error)
      const result = await svc.service.read({
        ...(typeof args.feature === 'string' ? { feature: args.feature } : {}),
        ...(typeof args.artifact === 'string' ? { artifact: args.artifact } : {}),
        ...(typeof args.file === 'string' ? { file: args.file } : {}),
        ...(typeof args.section === 'string' ? { section: args.section } : {}),
        ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
        ...(typeof args.maxChars === 'number' ? { maxChars: args.maxChars } : {}),
      })
      return result.ok ? jsonResult(result) : fail(result.error)
    },
  ]

  function artifactTool(input: {
    tool: Exclude<
      SpecCapabilityTool,
      'spec::new' | 'spec::contracts' | 'spec::implement' | 'spec::analyze'
    >
    artifact: string
    stage?: SpecStage
    description: string
    usage: string
    requiresFeature?: boolean
  }): [ToolDefinition, ToolHandler] {
    return [
      {
        name: input.tool,
        category: 'cmd',
        description: `${input.description} 调用时会自动带上 ${SPEC_BOOK_BY_TOOL[input.tool]} 方法书。`,
        inputSchema: writeSchema({}, input.requiresFeature !== false),
        usage: input.usage,
        source: 'builtin',
      },
      async (args, ctx): Promise<CallToolResult> => {
        if (!getRemoteWorkspace(ctx.sessionId)) return rustOnlyResult(input.tool)
        const svc = service(ctx)
        if (!svc.ok) return withMethod(input.tool, { ok: false, error: svc.error }, true)
        const result = await svc.service.write({
          ...writeArgs(args),
          artifact: input.artifact,
          ...(input.stage ? { stage: input.stage } : {}),
        })
        return withMethod(input.tool, result, !result.ok)
      },
    ]
  }

  const create: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::new',
      category: 'cmd',
      description:
        '开一个新规格（spec-kit）：在 specs/ 下建 <NNN>-<slug>/，从模板生成 spec.md，并初始化 .specify/（宪法 + 模板 + 索引）。返回 feature id；随后用 spec::specify 写规格。调用时会自动带上 waw-spec-specify 方法书。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'feature 名称（会转成目录 slug）' },
          description: { type: 'string', description: '一句话描述，写进 spec.md 的 Input' },
        },
        required: ['name'],
      },
      usage: '新需求先 spec::new 建 feature，再 spec::specify 写 spec；不要手建 specs 目录。',
      source: 'builtin',
    },
    async (args, ctx): Promise<CallToolResult> => {
      if (!getRemoteWorkspace(ctx.sessionId)) return rustOnlyResult('spec::new')
      const svc = service(ctx)
      if (!svc.ok) return withMethod('spec::new', { ok: false, error: svc.error }, true)
      const result = await svc.service.create({
        name: String(args.name ?? ''),
        ...(typeof args.description === 'string' ? { description: args.description } : {}),
      })
      return withMethod('spec::new', result, !result.ok)
    },
  ]

  const contracts: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::contracts',
      category: 'cmd',
      description:
        '写一个接口契约：在 <feature>/contracts/<file>.md 写一份。file 形如 http-api.md / events.md；mode=append 追加，overwrite 整篇覆盖。调用时会自动带上 waw-spec-contracts 方法书。',
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', description: 'feature id' },
          file: { type: 'string', description: '契约文件名，如 http-api.md' },
          content: { type: 'string', description: 'Markdown 正文' },
          mode: { type: 'string', enum: ['append', 'overwrite'] },
        },
        required: ['feature', 'file', 'content'],
      },
      usage: '一个契约一个文件：接口/事件/CLI 各一份，写可用形态与失败路径，不写实现细节。',
      source: 'builtin',
    },
    async (args, ctx): Promise<CallToolResult> => {
      if (!getRemoteWorkspace(ctx.sessionId)) return rustOnlyResult('spec::contracts')
      const svc = service(ctx)
      if (!svc.ok) return withMethod('spec::contracts', { ok: false, error: svc.error }, true)
      const mode =
        args.mode === 'append' ? 'append' : args.mode === 'overwrite' ? 'overwrite' : undefined
      const result = await svc.service.writeContract({
        ...(typeof args.feature === 'string' ? { feature: args.feature } : {}),
        file: String(args.file ?? ''),
        content: String(args.content ?? ''),
        ...(mode ? { mode } : {}),
      })
      return withMethod('spec::contracts', result, !result.ok)
    },
  ]

  const implement: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::implement',
      category: 'cmd',
      description:
        '推进实现：按 tasks.md 的 T### 勾选任务（done 默认 true），返回总数与剩余。调用时会自动带上 waw-spec-implement 方法书。',
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', description: 'feature id' },
          taskId: { type: 'string', description: '任务 id，如 T012' },
          done: { type: 'boolean', description: 'true 勾选（默认），false 取消勾选' },
        },
        required: ['feature', 'taskId'],
      },
      usage: '做完一项立刻勾一项；验证结果记在任务行旁，不许伪造完成。',
      source: 'builtin',
    },
    async (args, ctx): Promise<CallToolResult> => {
      if (!getRemoteWorkspace(ctx.sessionId)) return rustOnlyResult('spec::implement')
      const svc = service(ctx)
      if (!svc.ok) return withMethod('spec::implement', { ok: false, error: svc.error }, true)
      const result = await svc.service.toggleTask({
        ...(typeof args.feature === 'string' ? { feature: args.feature } : {}),
        taskId: String(args.taskId ?? ''),
        ...(typeof args.done === 'boolean' ? { done: args.done } : {}),
      })
      return withMethod('spec::implement', result, !result.ok)
    },
  ]

  const analyze: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::analyze',
      category: 'cmd',
      description:
        '实现前的一致性核对（只读）：检查 spec/plan/tasks 是否齐全、每条 FR/SC 是否被任务覆盖、还有多少未完成任务，返回 findings。调用时会自动带上 waw-spec-analyze 方法书。',
      inputSchema: {
        type: 'object',
        properties: { feature: { type: 'string', description: 'feature id' } },
        required: ['feature'],
      },
      usage: '只报不改：有阻塞项先回对应阶段修，不要把问题留到 implement。',
      source: 'builtin',
    },
    async (args, ctx): Promise<CallToolResult> => {
      if (!getRemoteWorkspace(ctx.sessionId)) return rustOnlyResult('spec::analyze')
      const svc = service(ctx)
      if (!svc.ok) return withMethod('spec::analyze', { ok: false, error: svc.error }, true)
      const result = await svc.service.analyze(
        typeof args.feature === 'string' ? args.feature : undefined,
      )
      return withMethod('spec::analyze', result, !result.ok)
    },
  ]

  return [
    index,
    read,
    create,
    artifactTool({
      tool: 'spec::specify',
      artifact: 'spec',
      stage: 'specify',
      description: '写 spec.md（用户故事、FR/SC、验收场景），不含技术细节。',
      usage: '一节一节写：先 overwrite 建骨架，再 replace/append 补节。',
    }),
    artifactTool({
      tool: 'spec::clarify',
      artifact: 'spec',
      stage: 'clarify',
      description: '把消歧结论写回 spec.md 的 `## Clarifications`，并更新受影响的节。',
      usage: '一次问全（≤3 问）；没有歧义就记一行“无需澄清”。',
    }),
    artifactTool({
      tool: 'spec::plan',
      artifact: 'plan',
      stage: 'plan',
      description: '写 plan.md（技术上下文、宪法门槛、影响面、目录落点）。',
      usage: '只写技术计划；研究/数据模型/契约/quickstart 用各自的工具。',
    }),
    artifactTool({
      tool: 'spec::research',
      artifact: 'research',
      stage: 'plan',
      description: '写 research.md：把每个 NEEDS CLARIFICATION 变成“问题 → 结论 → 依据”。',
      usage: '一条研究项一节；查代码/文档，不猜。',
    }),
    artifactTool({
      tool: 'spec::data-model',
      artifact: 'data-model',
      stage: 'plan',
      description: '写 data-model.md：实体、字段、关系、约束、状态迁移。',
      usage: '每条迁移写触发条件与失败路径。',
    }),
    artifactTool({
      tool: 'spec::quickstart',
      artifact: 'quickstart',
      stage: 'plan',
      description: '写 quickstart.md：最小可跑的验证路径（命令、预期现象、清理）。',
      usage: '写真实命令与预期输出，供 implement/verify 直接复跑。',
    }),
    artifactTool({
      tool: 'spec::tasks',
      artifact: 'tasks',
      stage: 'tasks',
      description: '写 tasks.md：T### 编号、[P]/[USn] 标记、按用户故事分组、每项可独立验收。',
      usage: '测试任务指向 spec::tests 的用例；一条任务一轮可完成。',
    }),
    artifactTool({
      tool: 'spec::tests',
      artifact: 'tests',
      stage: 'tasks',
      description: '写 tests.md：用例 ↔ FR/SC 映射、前置数据、命令、先失败后通过的预期。',
      usage: '每个 P1 验收场景至少一条；写清怎么跑、看什么。',
    }),
    artifactTool({
      tool: 'spec::checklist',
      artifact: 'checklist',
      description: '写 checklist.md：需求质量检查单，每条可用是/否判定（CHK###）。',
      usage: '检查文档质量，不是功能验收；不要预勾。',
    }),
    artifactTool({
      tool: 'spec::verify',
      artifact: 'verify',
      stage: 'verify',
      description: '写 verify.md：逐条对照 SC/验收场景的结论（通过/未验证/失败）与证据。',
      usage: '只记事实；未验证项写原因，不写成通过。',
    }),
    artifactTool({
      tool: 'spec::constitution',
      artifact: 'constitution',
      description: '写 .specify/memory/constitution.md（项目宪法：门槛与不可违背项）。',
      usage: '改宪法要说明原因；已有条目尽量 replace 而不是整篇重写。',
      requiresFeature: false,
    }),
    contracts,
    implement,
    analyze,
  ]
}

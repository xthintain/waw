/**
 * 执行树的工具族：`cmd::design::*`。
 *
 * 这是机制而不是界面：树由模型维护，完成也由模型自检后确认；用户在副栏只
 * 保留打回。工具负责把模型的设计变成可展示、可确认、可验证的节点；规则全在
 * `tree.ts`，落盘与广播在 `service.ts`，宿主打回走同一条 service。
 *
 * `open` 的返回体前置方法书正文：模型第一次调用就拿到完整方法，不必先
 * `skill::read`（方法书仍可在设置里编辑，与 spec 的做法一致）。
 */
import type { DesignExecution, DesignNode, DesignTree } from '@waw/shared-types'
import { jsonResult } from '../../agent/tools/_result.js'
import type { CallToolResult, ToolContext, ToolDefinition, ToolHandler } from '../../agent/types.js'
import { nodeById, pathOf, structuralIssues } from './tree.js'
import { summaryForModel, type DesignService, type DesignServiceResult } from './service.js'
import { verificationForModel } from './verification-plan.js'

export const DESIGN_TOOL_NAMES = [
  'cmd::design::open',
  'cmd::design::add_node',
  'cmd::design::update_node',
  'cmd::design::move_node',
  'cmd::design::delete_node',
  'cmd::design::start_node',
  'cmd::design::complete_node',
  'cmd::design::confirm_node',
  'cmd::design::run',
  'cmd::design::verify',
  'cmd::design::close',
  'cmd::design::get',
] as const

const KIND_ENUM = ['module', 'feature', 'capability', 'description'] as const

const DESIGN_HINT =
  '整棵树在桌面右侧副栏「执行树」页签；不要把节点或 tag 贴进聊天。手动推进一次只开一个分支，complete_node 后自检并 confirm_node；要并发实现叶子用 cmd::design::run，依赖未完成的节点会阻塞等待。叶子 tag 必须是原子计划（一件交付、一条验收、≤3 个落点），多件事拆成兄弟叶子。'

function executionView(
  execution: DesignExecution | undefined,
  tree?: DesignTree | null,
): Record<string, unknown> | null {
  if (!execution) return null
  const titleOf = (id: string): string | undefined =>
    tree?.nodes.find((node) => node.id === id)?.title
  const notable = execution.entries.filter(
    (entry) => entry.state === 'running' || entry.state === 'failed' || entry.state === 'blocked',
  )
  return {
    id: execution.id,
    status: execution.status,
    ...(execution.phase ? { phase: execution.phase } : {}),
    maxConcurrent: execution.maxConcurrent,
    startedAt: execution.startedAt,
    ...(execution.endedAt ? { endedAt: execution.endedAt } : {}),
    progress: {
      implemented: execution.entries.filter((entry) => entry.state === 'implemented').length,
      failed: execution.entries.filter((entry) => entry.state === 'failed').length,
      blocked: execution.entries.filter((entry) => entry.state === 'blocked').length,
      running: execution.entries.filter((entry) => entry.state === 'running').length,
      total: execution.entries.length,
    },
    ...(execution.test ? { test: execution.test } : {}),
    ...(execution.conflicts?.length
      ? {
          conflicts: execution.conflicts.map((conflict) => ({
            nodeIds: conflict.nodeIds,
            paths: conflict.paths,
            serialized: conflict.serialized,
          })),
        }
      : {}),
    ...(execution.error ? { error: execution.error } : {}),
    ...(notable.length > 0
      ? {
          nodes: notable.map((entry) => ({
            nodeId: entry.nodeId,
            ...(titleOf(entry.nodeId) ? { title: titleOf(entry.nodeId) } : {}),
            state: entry.state,
            ...(entry.note ? { note: entry.note } : {}),
          })),
        }
      : {}),
  }
}

export function designTools(deps: {
  service: DesignService
  method: () => string | null
}): Array<[ToolDefinition, ToolHandler]> {
  const { service } = deps

  function withMethod(value: unknown, isError = false): CallToolResult {
    const body = deps.method()
    return {
      content: [
        {
          type: 'text' as const,
          text: body
            ? `## 方法书：waw-design-tree\n\n${body.trim()}`
            : '## 方法书：waw-design-tree\n\n（未找到 waw-design-tree/SKILL.md；按工具 usage 推进：项目→模块→功能→能力组件/描述，逐分支完成并确认，收尾先 verify。）',
        },
        { type: 'text' as const, text: JSON.stringify(value, null, 2) },
      ],
      isError,
    }
  }

  function fail(error: string, extra: Record<string, unknown> = {}): CallToolResult {
    return jsonResult({ error, ...extra }, true)
  }

  function success(
    result: DesignServiceResult,
    extra: Record<string, unknown> = {},
  ): CallToolResult {
    if (!result.tree) return fail('执行树状态丢失；用 cmd::design::get 重新读取')
    return jsonResult({
      ok: true,
      ...extra,
      ...(result.cascaded?.length ? { cascaded: result.cascaded } : {}),
      ...(result.atomicityWarnings?.length ? { atomicityWarnings: result.atomicityWarnings } : {}),
      ...guide(result.tree),
    })
  }

  function guide(tree: DesignTree): Record<string, unknown> {
    const current = tree.currentNodeId ? nodeById(tree, tree.currentNodeId) : undefined
    const nodeView = (node: DesignNode) => ({
      id: node.id,
      parentId: node.parentId,
      kind: node.kind,
      title: node.title,
      status: node.status,
      tag: node.tag,
      ...(node.dependsOn?.length ? { dependsOn: node.dependsOn } : {}),
      ...(node.note ? { note: node.note } : {}),
    })
    return {
      ...summaryForModel(tree),
      ...(current
        ? {
            currentBranches: pathOf(tree, current.id).map((node) => ({
              id: node.id,
              title: node.title,
              kind: node.kind,
              status: node.status,
            })),
            currentNode: nodeView(current),
          }
        : {}),
      structuralIssues: structuralIssues(tree).map((issue) => ({
        code: issue.code,
        nodeId: issue.nodeId,
        message: issue.message,
      })),
      hint: DESIGN_HINT,
    }
  }

  const tools: Array<[ToolDefinition, ToolHandler]> = [
    [
      {
        name: 'cmd::design::open',
        description:
          '开一棵执行树：把一次设计——新项目，或对现有项目的整体性修改/更新——表达成「项目 → 模块 → 功能 → 能力组件/功能描述」的节点树，实时展示在桌面右侧副栏。每个节点必须带 tag（该节点的详细设计文档，按 概述 / 机制 / 策略 / 架构 / 边界 / 验收 分层，机制与策略每条给出可点名的设计决定）。可执行叶子（无子节点的 capability / description）的 tag 必须是原子计划：一件交付、一条验收、≤3 个落点；多件事拆成兄弟叶子并用 depends_on 串联。树与 todo 同机制，完成由模型自检后确认，并按会话落盘（强杀 / 暂停后回来状态还在）。',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '项目名或本次改动的名字' },
            objective: { type: 'string', description: '本次设计/改动要达到的目标' },
          },
          required: ['title'],
        },
        usage:
          '用于方案设计、架构、模块拆分，以及对现有项目的整体性修改/更新（改哪些模块、每个功能怎么改）。先 open，再按层次 add_node 建树；叶子节点写成原子计划（一件交付、一条验收、≤3 个落点），多件事拆成兄弟叶子。树只建一次，后续用 add/update/start/complete 推进。小问答、单文件小改不要建树。open 的返回带方法书，先读完再动手。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx: ToolContext) => {
        const result = await service.open(
          {
            title: String(args.title ?? ''),
            ...(typeof args.objective === 'string' ? { objective: args.objective } : {}),
          },
          ctx.sessionId,
        )
        if (!result.ok) return withMethod({ error: result.error }, true)
        return withMethod({ ok: true, ...guide(result.tree as DesignTree) })
      },
    ],
    [
      {
        name: 'cmd::design::add_node',
        description:
          '往执行树加一个节点。根节点必须是 module；module 下放 feature（或子 module），feature 下放 capability / description。tag 必填且要写成该节点的详细设计文档（概述 / 机制 / 策略 / 架构 / 边界 / 验收），机制与策略每条先给可点名的设计决定，不是一句标题复述。capability / description 叶子必须是原子计划：概述一句话、验收一条、架构落点 ≤3；多件事拆成同级叶子。',
        inputSchema: {
          type: 'object',
          properties: {
            parentId: { type: 'string', description: '父节点 id；省略表示根（module）' },
            kind: { type: 'string', enum: [...KIND_ENUM] },
            title: { type: 'string', description: '节点名，简短' },
            tag: {
              type: 'string',
              description:
                '该节点的详细设计文档：## 概述 / ## 机制 / ## 策略 / ## 架构 / ## 边界 / ## 验收；机制与策略每条写成「名字：说明」；capability/description 叶子必须是原子计划：一条验收、架构 ≤3 个落点',
            },
            depends_on: {
              type: 'array',
              items: { type: 'string' },
              description: '必须先完成的节点 id（可多个）。并行实现运行时据此阻塞等待。',
            },
          },
          required: ['kind', 'title', 'tag'],
        },
        usage:
          '建树时用；把设计完整拆到能力/描述层，让用户不读长文也能看懂每个模块、功能、能力的计划。已有节点改内容用 update_node，不要重复建。叶子 tag 保持原子（一件交付/一条验收/≤3 落点），多交付拆成兄弟叶子；写入非原子叶子不会被拒绝，但返回体会附 atomicityWarnings 软警告。depends_on 填已存在节点的 id：并行实现只在依赖完成后派发该节点的 agent。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const kind = String(args.kind ?? '')
        if (!(KIND_ENUM as readonly string[]).includes(kind)) {
          return fail(`kind 必须是 ${KIND_ENUM.join(' | ')}`)
        }
        const result = await service.addNode(
          {
            ...(typeof args.parentId === 'string' && args.parentId.trim()
              ? { parentId: args.parentId.trim() }
              : {}),
            kind: kind as (typeof KIND_ENUM)[number],
            title: String(args.title ?? ''),
            tag: String(args.tag ?? ''),
            ...(Array.isArray(args.depends_on)
              ? { dependsOn: args.depends_on.map((id) => String(id)) }
              : {}),
          },
          ctx.sessionId,
        )
        if (!result.ok) return fail(result.error ?? 'add_node failed')
        return success(result)
      },
    ],
    [
      {
        name: 'cmd::design::update_node',
        description:
          '改已有节点的标题、tag（详细设计文档）、类型或依赖。tag 不能改成空，仍按 概述 / 机制 / 策略 / 架构 / 边界 / 验收 分层；capability/description 叶子仍须是原子计划（一件交付、一条验收、≤3 个落点）；改类型时层级归属必须合法。',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            title: { type: 'string' },
            tag: { type: 'string' },
            kind: { type: 'string', enum: [...KIND_ENUM] },
            depends_on: {
              type: 'array',
              items: { type: 'string' },
              description: '新的依赖节点 id 列表；传空数组表示清空依赖。',
            },
          },
          required: ['nodeId'],
        },
        usage:
          '用户改主意或项目变了就改对应节点（范围、验收、依赖），让副栏始终是用户看到的最新计划，不要另加重复节点。叶子 tag 保持原子（一件交付/一条验收/≤3 落点）；非原子时返回体附 atomicityWarnings 软警告。改已确认/待确认节点的计划或依赖会把它退回 pending、清掉确认，并级联把传递依赖它且已确认/待确认的下游退回 pending（返回 cascaded 列出）——按新 tag 重做并重新确认。树已 close 就先 close status="active" 重开。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const kind = typeof args.kind === 'string' ? String(args.kind) : undefined
        if (kind !== undefined && !(KIND_ENUM as readonly string[]).includes(kind)) {
          return fail(`kind 必须是 ${KIND_ENUM.join(' | ')}`)
        }
        const result = await service.updateNode(
          {
            nodeId: String(args.nodeId ?? ''),
            ...(typeof args.title === 'string' ? { title: args.title } : {}),
            ...(typeof args.tag === 'string' ? { tag: args.tag } : {}),
            ...(kind ? { kind: kind as (typeof KIND_ENUM)[number] } : {}),
            ...(Array.isArray(args.depends_on)
              ? { dependsOn: args.depends_on.map((id) => String(id)) }
              : {}),
          },
          ctx.sessionId,
        )
        if (!result.ok) return fail(result.error ?? 'update_node failed')
        return success(result)
      },
    ],
    [
      {
        name: 'cmd::design::move_node',
        description:
          '把节点（连同子树）移到另一个父节点下；parentId 留空表示移到根。不能移到自己的后代下。',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            parentId: { type: 'string', description: '新父节点 id；留空 = 根' },
          },
          required: ['nodeId'],
        },
        usage: '发现模块/功能归属拆错时整理层级；层级不设深度与宽度上限，副栏显示整棵树。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const result = await service.moveNode(
          {
            nodeId: String(args.nodeId ?? ''),
            parentId:
              typeof args.parentId === 'string' && args.parentId.trim()
                ? args.parentId.trim()
                : null,
          },
          ctx.sessionId,
        )
        if (!result.ok) return fail(result.error ?? 'move_node failed')
        return success(result)
      },
    ],
    [
      {
        name: 'cmd::design::delete_node',
        description: '删除节点及其整棵子树。',
        inputSchema: {
          type: 'object',
          properties: { nodeId: { type: 'string' } },
          required: ['nodeId'],
        },
        usage: '设计被否决或重复建了节点时用；删除会级联，删功能前先确认其能力节点确实不要了。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const result = await service.deleteNode(String(args.nodeId ?? ''), ctx.sessionId)
        if (!result.ok) return fail(result.error ?? 'delete_node failed')
        return success(result, { deleted: result.deleted })
      },
    ],
    [
      {
        name: 'cmd::design::start_node',
        description:
          '把某个节点设为当前实现目标（in_progress），它成为副栏聚焦的分支。同一时间只能有一个；还有节点等确认时不能开新分支。',
        inputSchema: {
          type: 'object',
          properties: { nodeId: { type: 'string' } },
          required: ['nodeId'],
        },
        usage:
          '按 get 的 nextUp 选下一个可做节点，一次推进一个分支。开始后先读该节点的 tag，按它实现。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const result = await service.startNode(String(args.nodeId ?? ''), ctx.sessionId)
        if (!result.ok) return fail(result.error ?? 'start_node failed')
        return success(result)
      },
    ],
    [
      {
        name: 'cmd::design::complete_node',
        description:
          '模型把当前节点标记为「待确认」（awaiting_confirmation），附 note 说明做了什么、证据在哪。随后必须自检并调用 confirm_node 确认，不要停在这里等用户；用户仍可在副栏打回。',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            note: { type: 'string', description: '完成说明与证据（file:line、命令、测试）' },
          },
          required: ['nodeId'],
        },
        usage:
          '节点确实按 tag 实现并验证过之后调用；接着调用 confirm_node 确认该节点，再继续下一个分支。被用户打回时节点会回到 in_progress 并带打回原因。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const result = await service.completeNode(
          {
            nodeId: String(args.nodeId ?? ''),
            ...(typeof args.note === 'string' ? { note: args.note } : {}),
          },
          ctx.sessionId,
        )
        if (!result.ok) return fail(result.error ?? 'complete_node failed')
        return success(result)
      },
    ],
    [
      {
        name: 'cmd::design::confirm_node',
        description:
          '模型确认自己已实现的节点：把「待确认」（awaiting_confirmation）置为 done，可一次确认多个。确认前先按节点 tag 的验收项自检实现与证据；并行实现结束后用它确认已实现的单元。',
        inputSchema: {
          type: 'object',
          properties: {
            nodeIds: {
              type: 'array',
              items: { type: 'string' },
              minItems: 1,
              description: '要确认的节点 id（可多个）',
            },
          },
          required: ['nodeIds'],
        },
        usage:
          'complete_node 之后调用：先核对实现符合 tag、改动真实接线、相关检查已跑；确认无误就确认，不要等用户点按钮。运行中也可确认。已 done 的 id 幂等忽略；failed / blocked 节点先修好、重新 complete_node 再确认。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const nodeIds = Array.isArray(args.nodeIds)
          ? args.nodeIds.filter((id): id is string => typeof id === 'string')
          : []
        const result = await service.confirmNodes(nodeIds, ctx.sessionId)
        if (!result.ok) return fail(result.error ?? 'confirm_node failed')
        return success(result, { confirmed: result.confirmed ?? 0 })
      },
    ],
    [
      {
        name: 'cmd::design::run',
        description:
          '并行实现运行：把无子节点的 capability / description 叶子按 depends_on 并发派发给隔离子 agent。依赖没完成的节点停在等待态、不占并发名额；依赖完成后立刻派发新 agent，把相关节点的实现接成通路。启动前会检查所有执行单元的原子性：非原子叶子默认拒绝启动（列出节点与原因），显式 allow_non_atomic: true 才放行；无依赖关系且「架构」落点重叠的单元会在本次运行中自动串行化（不改树上的 depends_on，冲突决定写入 execution.conflicts）。全部实现完成后一个集成 agent 收口：跨节点接线、跑项目真实测试并修回归。运行状态写回执行树（副栏可见），运行期间不能改树。',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['run', 'status', 'cancel'],
              description: 'run（默认）启动；status 读当前运行；cancel 停止。',
            },
            max_concurrent: {
              type: 'number',
              description: '同时运行的实现 agent 数，默认 3，上限 6。',
            },
            test_command: {
              type: 'string',
              description: '集成阶段的真实测试命令；省略时由集成 agent 从项目脚本推断。',
            },
            wait: {
              type: 'boolean',
              description:
                'true 则阻塞到运行结束（像 verify 一样直接拿结论）；默认 false 立即返回运行快照。',
            },
            allow_non_atomic: {
              type: 'boolean',
              description:
                'true = 显式覆盖原子性前置检查，派发 tag_not_atomic 的叶子（默认 false 拒绝启动）。',
            },
          },
          required: [],
        },
        usage:
          '设计要求已经完整拆成叶子节点、并声明好 depends_on 之后调用。只跑 pending / blocked / in_progress 的可执行叶子（无子节点的 capability/description）；已待确认或已完成的叶子不重跑（全部已实现时只跑集成与测试）。叶子 tag 非原子会被拒绝，先拆成兄弟叶子或收敛 tag，或显式 allow_non_atomic: true 覆盖。落点冲突对在本次运行自动串行，返回 execution.conflicts 列出。依赖失败会让下游 blocked、其余分支照跑。运行中不要 add/update/delete/start/complete/reject；confirm_node 不受影响。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const action = String(args.action ?? 'run').trim() || 'run'
        if (action === 'status') {
          const tree = await service.read(ctx.sessionId)
          if (!tree || tree.status === 'cleared') return fail('本会话还没有执行树')
          return jsonResult({
            ok: true,
            execution: executionView(tree.execution, tree),
          })
        }
        if (action === 'cancel') {
          const result = await service.cancelExecution(ctx.sessionId)
          if (!result.ok) return fail(result.error ?? 'cancel failed')
          return jsonResult({
            ok: true,
            execution: executionView(result.tree?.execution, result.tree),
          })
        }
        if (action !== 'run') return fail('action 必须是 run | status | cancel')
        const maxConcurrent =
          typeof args.max_concurrent === 'number' ? args.max_concurrent : undefined
        const result = await service.startExecution(
          {
            ...(maxConcurrent !== undefined ? { maxConcurrent } : {}),
            ...(typeof args.test_command === 'string' && args.test_command.trim()
              ? { testCommand: args.test_command.trim() }
              : {}),
            ...(args.wait === true ? { wait: true } : {}),
            ...(args.allow_non_atomic === true ? { allowNonAtomic: true } : {}),
          },
          ctx.sessionId,
        )
        if (!result.ok) {
          return jsonResult(
            {
              ok: false,
              error: result.error,
              ...(result.issues?.length ? { issues: result.issues } : {}),
              execution: executionView(result.tree?.execution, result.tree),
            },
            true,
          )
        }
        return jsonResult({
          ok: true,
          execution: executionView(result.tree?.execution, result.tree),
          ...(result.atomicityWarnings?.length
            ? { atomicityWarnings: result.atomicityWarnings }
            : {}),
          ...(result.tree ? guide(result.tree) : {}),
        })
      },
    ],
    [
      {
        name: 'cmd::design::verify',
        description:
          '阻塞式完整性验证：先跑结构检查（tag 为空/缺段、叶子 tag 非原子、功能无子节点、同级重名、未完成节点），通过后启动并发工作流——每个需要核对的功能一个只读 Agent，核对工作区里是否真的按 tag 实现；工作流进度实时显示在副栏。默认增量：只重验子树变过或上次没通过的功能，其余沿用上次结论；full=true 才整棵树重跑。工具要等验证结束才返回。',
        inputSchema: {
          type: 'object',
          properties: {
            full: {
              type: 'boolean',
              description: 'true = 忽略上次结论，整棵树全部重验（默认 false，增量）',
            },
          },
        },
        usage:
          '本次设计（含对现有项目的整体性修改/更新）的实现全部完成并确认后调用。不通过就按返回的 issues 补实现、补描述或改树后再 verify（只会重跑上次没通过/改过的功能）。结构检查会报 tag_not_atomic：叶子 tag 须是原子计划（一件交付、一条验收、≤3 个落点），按 issues 拆成兄弟叶子或收敛 tag 后重新 verify。验证通过且树未再变更才允许 close。若代码改动没有经过执行树（树没变但工作区变了），用 full=true 强制全量。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const result = await service.verify(ctx.sessionId, args.full === true ? { full: true } : {})
        if (!result.ok) {
          return jsonResult(
            {
              ok: false,
              error: result.error,
              ...(result.issues ? { issues: result.issues } : {}),
              hint: result.issues?.length
                ? '按 issues 逐项修正（nodeId 对应副栏节点），然后重新 cmd::design::verify。'
                : undefined,
            },
            true,
          )
        }
        return jsonResult({
          ok: true,
          verification: verificationForModel(result.tree?.verification),
        })
      },
    ],
    [
      {
        name: 'cmd::design::close',
        description:
          '结束执行树（status="done"）或重新打开（status="active"）。done 要求：所有节点已确认完成（或 skipped），且完整性验证 passed、验证时的 revision 与当前树一致。',
        inputSchema: {
          type: 'object',
          properties: { status: { type: 'string', enum: ['active', 'done'] } },
          required: ['status'],
        },
        usage:
          'verify 通过后才 close status="done"；树之后又改过（revision 变化）必须重新 verify。用户改主意、项目改动后需要继续编辑时，close status="active" 重开同一棵树（节点与确认历史保留）。不要在正文里宣布结束而不 close。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const status = args.status === 'active' ? 'active' : args.status === 'done' ? 'done' : null
        if (!status) return fail('status 必须是 active 或 done')
        const result = await service.close(status, ctx.sessionId)
        if (!result.ok) return fail(result.error ?? 'close failed')
        return success(result)
      },
    ],
    [
      {
        name: 'cmd::design::get',
        description:
          '读当前执行树的位置：当前分支路径、当前节点全文 tag、待确认节点、nextUp、结构与验证状态。只回必要的部分，不返回整棵树。',
        inputSchema: { type: 'object', properties: {} },
        usage:
          '上下文压缩、恢复会话或不确定下一步时调用；整棵树在副栏，不要要求用户贴树。每完成并确认一个分支后用 nextUp 选下一个。',
        source: 'builtin',
        category: 'cmd',
      },
      async (_args, ctx) => {
        const tree = await service.read(ctx.sessionId)
        if (!tree || tree.status === 'cleared') {
          return jsonResult({
            tree: null,
            hint: '本会话还没有执行树；设计类任务先 cmd::design::open。',
          })
        }
        return jsonResult(guide(tree))
      },
    ],
  ]
  return tools
}

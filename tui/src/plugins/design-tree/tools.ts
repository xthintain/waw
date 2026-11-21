/**
 * 设计树的工具族：`cmd::design::*`。
 *
 * 这是机制而不是界面：树由模型维护，用户只在副栏确认。工具负责把模型的设计
 * 变成可展示、可确认、可验证的节点；规则全在 `tree.ts`，落盘与广播在
 * `service.ts`，宿主确认按钮走同一条 service。
 *
 * `open` 的返回体前置方法书正文：模型第一次调用就拿到完整方法，不必先
 * `skill::read`（方法书仍可在设置里编辑，与 spec 的做法一致）。
 */
import type { DesignNode, DesignTree } from '@waw/shared-types'
import { jsonResult } from '../../agent/tools/_result.js'
import type { CallToolResult, ToolContext, ToolDefinition, ToolHandler } from '../../agent/types.js'
import { nodeById, pathOf, structuralIssues } from './tree.js'
import { summaryForModel, type DesignService, type DesignServiceResult } from './service.js'

export const DESIGN_TOOL_NAMES = [
  'cmd::design::open',
  'cmd::design::add_node',
  'cmd::design::update_node',
  'cmd::design::move_node',
  'cmd::design::delete_node',
  'cmd::design::start_node',
  'cmd::design::complete_node',
  'cmd::design::verify',
  'cmd::design::close',
  'cmd::design::get',
] as const

const KIND_ENUM = ['module', 'feature', 'capability', 'description'] as const

const DESIGN_HINT =
  '整棵树在桌面右侧副栏「设计树」页签；不要把节点或 tag 贴进聊天。一次只推进一个分支，完成后等用户在面板确认。'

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
    if (!result.tree) return fail('设计树状态丢失；用 cmd::design::get 重新读取')
    return jsonResult({ ok: true, ...extra, ...guide(result.tree) })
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
          '开一棵设计树：把一次设计——新项目，或对现有项目的整体性修改/更新——表达成「项目 → 模块 → 功能 → 能力组件/功能描述」的节点树，实时展示在桌面右侧副栏。每个节点必须带 tag（该节点的详细设计文档，按 概述 / 机制 / 策略 / 架构 / 边界 / 验收 分层，机制与策略每条给出可点名的设计决定）。树与 todo 同机制但完成需用户确认，并按会话落盘（强杀 / 暂停后回来状态还在）。',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '项目名或本次改动的名字' },
            objective: { type: 'string', description: '本次设计/改动要达到的目标' },
          },
          required: ['title'],
        },
        usage:
          '用于方案设计、架构、模块拆分，以及对现有项目的整体性修改/更新（改哪些模块、每个功能怎么改）。先 open，再按层次 add_node 建树；树只建一次，后续用 add/update/start/complete 推进。小问答、单文件小改不要建树。open 的返回带方法书，先读完再动手。',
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
          '往设计树加一个节点。根节点必须是 module；module 下放 feature（或子 module），feature 下放 capability / description。tag 必填且要写成该节点的详细设计文档（概述 / 机制 / 策略 / 架构 / 边界 / 验收），机制与策略每条先给可点名的设计决定，不是一句标题复述。',
        inputSchema: {
          type: 'object',
          properties: {
            parentId: { type: 'string', description: '父节点 id；省略表示根（module）' },
            kind: { type: 'string', enum: [...KIND_ENUM] },
            title: { type: 'string', description: '节点名，简短' },
            tag: {
              type: 'string',
              description:
                '该节点的详细设计文档：## 概述 / ## 机制 / ## 策略 / ## 架构 / ## 边界 / ## 验收；机制与策略每条写成「名字：说明」',
            },
          },
          required: ['kind', 'title', 'tag'],
        },
        usage:
          '建树时用；把设计完整拆到能力/描述层，让用户不读长文也能看懂每个模块、功能、能力的计划。已有节点改内容用 update_node，不要重复建。',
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
          '改已有节点的标题、tag（详细设计文档）或类型。tag 不能改成空，仍按 概述 / 机制 / 策略 / 架构 / 边界 / 验收 分层；改类型时层级归属必须合法。',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            title: { type: 'string' },
            tag: { type: 'string' },
            kind: { type: 'string', enum: [...KIND_ENUM] },
          },
          required: ['nodeId'],
        },
        usage:
          '用户改主意或项目变了就改对应节点（范围、验收、依赖），让副栏始终是用户看到的最新计划，不要另加重复节点。改已确认/待确认节点的计划会把它退回 pending、清掉确认——按新 tag 重做并重新确认。树已 close 就先 close status="active" 重开。',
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
        usage:
          '发现模块/功能归属拆错时整理层级；层级不设深度与宽度上限，但展示层会只聚焦当前分支。',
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
          '按 get 的 nextUp 选下一个可做节点，一次一个分支（纵向或横向超过 5 级也只推进当前分支）。开始后先读该节点的 tag，按它实现。',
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
          '模型把当前节点标记为「待用户确认」（awaiting_confirmation），附 note 说明做了什么、证据在哪。模型不能直接把节点写成 done——done 只能由用户在副栏确认。',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            note: { type: 'string', description: '完成说明与证据（file:line、命令、测试）' },
          },
          required: ['nodeId'],
        },
        usage:
          '节点确实按 tag 实现并验证过之后调用；然后告诉用户「请在副栏确认」，不要继续做下一个分支。被用户打回时节点会回到 in_progress 并带打回原因。',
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
        name: 'cmd::design::verify',
        description:
          '阻塞式完整性验证：先跑结构检查（tag 为空、功能无子节点、同级重名、未完成节点），通过后启动并发工作流——每个 feature 一个只读 Agent，核对工作区里是否真的按 tag 实现；工作流进度实时显示在副栏。工具要等验证结束才返回。',
        inputSchema: { type: 'object', properties: {} },
        usage:
          '本次设计（含对现有项目的整体性修改/更新）的实现全部完成、并经用户确认后调用。不通过就按返回的 issues 补实现或补描述，再 verify；验证通过且树未再变更才允许 close。',
        source: 'builtin',
        category: 'cmd',
      },
      async (_args, ctx) => {
        const result = await service.verify(ctx.sessionId)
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
        return jsonResult({ ok: true, verification: result.tree?.verification ?? null })
      },
    ],
    [
      {
        name: 'cmd::design::close',
        description:
          '结束设计树（status="done"）或重新打开（status="active"）。done 要求：所有节点已由用户确认完成（或 skipped），且完整性验证 passed、验证时的 revision 与当前树一致。',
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
          '读当前设计树的位置：当前分支路径、当前节点全文 tag、待确认节点、nextUp、结构与验证状态。只回必要的部分，不返回整棵树。',
        inputSchema: { type: 'object', properties: {} },
        usage:
          '上下文压缩、恢复会话或不确定下一步时调用；整棵树在副栏，不要要求用户贴树。每完成一个分支（用户确认后）用 nextUp 选下一个。',
        source: 'builtin',
        category: 'cmd',
      },
      async (_args, ctx) => {
        const tree = await service.read(ctx.sessionId)
        if (!tree || tree.status === 'cleared') {
          return jsonResult({
            tree: null,
            hint: '本会话还没有设计树；设计类任务先 cmd::design::open。',
          })
        }
        return jsonResult(guide(tree))
      },
    ],
  ]
  return tools
}

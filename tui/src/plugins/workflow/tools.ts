/**
 * The `workflow::*` tool family: templates, graph authoring, validation, runs.
 *
 * These definitions are copied from the web agent's `workflow.tools.ts` on
 * purpose — same names, same schemas, same guidance text — because a model that
 * learned the workflow vocabulary against the server must not have to relearn it
 * here. What differs is only what a single process can do: runs execute in
 * process (see `execute-graph.ts`), and `fill_run` binds a template per session
 * via `workflow::run` rather than via a "run from the workflow page" click.
 */
import type { BundledHost, ToolDefinition, ToolHandler } from '../../plugin/bundled.js'
import { jsonResult, textResult } from '../../agent/tools/_result.js'
import { EXPLORE_QUICK_TEMPLATE_ID, EXPLORE_TEMPLATE_ID } from './builtin-templates.js'
import { applyFills, extractFillSlots } from './fill-slots.js'
import { getNodeDefinition, listNodeDefinitions } from './kinds.js'
import { applyWorkflowPatch, type PatchOp } from './patch.js'
import type { WorkflowRuns } from './runs.js'
import { toObjectInfoEntry } from './schema.js'
import type { WorkflowTemplateStore } from './templates.js'
import type { WorkflowPrompt, WorkflowResources } from './types.js'
import { validateWorkflowPrompt } from './validate.js'

export const WORKFLOW_TOOL_NAMES = [
  'workflow::list_nodes',
  'workflow::get_node_info',
  'workflow::validate',
  'workflow::save_template',
  'workflow::list_templates',
  'workflow::get_template',
  'workflow::update_template',
  'workflow::patch_template',
  'workflow::run',
  'workflow::explore',
  'workflow::fill_run',
  'workflow::get_run',
  'workflow::list_runs',
  'workflow::build_link',
] as const

/**
 * What `workflow::run` returns is the SUBMISSION snapshot (`status: queued`),
 * not the run's current state — execution continues in the background. Say so
 * in the result, because a model that reads `queued` as final will conclude the
 * engine never started.
 */
const RUN_FOLLOW_UP =
  '已提交，执行在宿主后台继续；status=queued 只是提交快照。用 workflow::get_run 查状态/进度/outputs（runId 省略=本会话最新；未加载时先 tool::load）。'

/** Keep a long report from flooding one tool result. */
function clipOutputs(outputs: Record<string, unknown>, max = 8_000): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(outputs)) {
    out[key] =
      typeof value === 'string' && value.length > max
        ? `${value.slice(0, max)}\n…[已截断 ${value.length - max} 字符]`
        : value
  }
  return out
}

export interface WorkflowToolDeps {
  host: BundledHost
  templates: WorkflowTemplateStore
  runs: WorkflowRuns
  /**
   * sessionId → templateId, set by `workflow::run` when it was given a template.
   * That is this program's equivalent of the web's `boundWorkflowTemplateId`
   * session column — Phase E's workflow page will read it from the module api.
   */
  bindings: Map<string, string>
}

function def(d: Omit<ToolDefinition, 'source' | 'category'>): ToolDefinition {
  return { ...d, source: 'builtin', category: 'workflow' }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function asPrompt(raw: unknown): WorkflowPrompt | null {
  return isPlainObject(raw) ? (raw as WorkflowPrompt) : null
}

export function registerWorkflowTools(deps: WorkflowToolDeps): void {
  const { host, templates, runs, bindings } = deps
  const register = (definition: ToolDefinition, handler: ToolHandler) => {
    const r = host.tools.register(definition, handler)
    if (!r.ok) throw new Error(`${definition.name}: ${r.reason ?? 'registration refused'}`)
  }

  register(
    def({
      name: 'workflow::list_nodes',
      usage:
        '建图时用 category / q 缩小到候选节点；已知道节点名就直接 workflow::get_node_info 取完整 schema，不必整表列。',
      description:
        '列出工作流可用节点类型（ComfyUI 风格 class_type / 输入输出类型 / 分类）。创建图之前先调用以了解可连线类型。',
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string', description: '可选：按 category 过滤，如 input/agent/text' },
          q: { type: 'string', description: '可选：关键词搜索 display_name / aliases' },
        },
      },
    }),
    async (args) => {
      let list = listNodeDefinitions()
      const cat = typeof args.category === 'string' ? args.category.trim() : ''
      const q = typeof args.q === 'string' ? args.q.trim().toLowerCase() : ''
      if (cat) list = list.filter((d) => d.category === cat)
      if (q) {
        list = list.filter(
          (d) =>
            d.class_type.toLowerCase().includes(q) ||
            d.display_name.toLowerCase().includes(q) ||
            d.description.toLowerCase().includes(q) ||
            (d.search_aliases ?? []).some((a) => a.toLowerCase().includes(q)),
        )
      }
      return jsonResult(
        list.map((d) => ({
          class_type: d.class_type,
          display_name: d.display_name,
          category: d.category,
          description: d.description,
          return_types: d.return_types,
          inputs: Object.keys({
            ...(d.input_types.required ?? {}),
            ...(d.input_types.optional ?? {}),
          }),
        })),
      )
    },
  )

  register(
    def({
      name: 'workflow::get_node_info',
      usage: '拼或改图时确认某个节点的必填输入与输出槽位；class_type 从 workflow::list_nodes 拿。',
      description: '获取单个节点的完整 INPUT_TYPES / RETURN_TYPES（对齐 ComfyUI object_info）。',
      inputSchema: {
        type: 'object',
        properties: {
          class_type: { type: 'string', description: '节点 class_type，如 Agent、TextCombine' },
        },
        required: ['class_type'],
      },
    }),
    async (args) => {
      const ct = String(args.class_type ?? '').trim()
      const d = getNodeDefinition(ct)
      if (!d) return textResult(`unknown class_type: ${ct}`, true)
      return jsonResult(toObjectInfoEntry(d))
    },
  )

  register(
    def({
      name: 'workflow::validate',
      usage:
        '校验 ComfyUI API format 的 prompt 图（拓扑/必填/槽位类型）。提交 run / 存模板前应调用；也可传 templateId 免回填整图。',
      description:
        '校验 ComfyUI API format 的 prompt 图（拓扑、必填输入、槽位类型兼容）。提交 run / 存模板前应调用。支持两种方式：① 传 prompt（整张图对象）；② 传 templateId（自动读取该模板的图校验，免回填整图）。既无 prompt 也无 templateId 时请先用 workflow::list_templates + workflow::get_template 取得图，或用 workflow::list_nodes 建图；禁止传空串/空对象，二次校验失败后不要重复空调用。',
      inputSchema: {
        type: 'object',
        properties: {
          templateId: {
            type: 'string',
            description:
              '可选。传模板 id 时自动读取该模板的 prompt 图进行校验，免回填整图（二选一，优先于 prompt）。',
          },
          prompt: {
            type: 'object',
            description:
              '要校验的整张 prompt 图：nodeId → { class_type, inputs } 的对象。必须是对象，不可传空串/空对象。与 templateId 二选一。',
          },
        },
      },
    }),
    async (args) => {
      const templateId = String(args.templateId ?? '').trim()
      if (templateId) {
        const t = await templates.get(templateId)
        if (!t) return textResult(`template not found: ${templateId}`, true)
        return jsonResult(validateWorkflowPrompt(t.prompt))
      }

      const raw = args.prompt
      const empty =
        raw == null ||
        typeof raw === 'boolean' ||
        typeof raw === 'number' ||
        (typeof raw === 'string' && !raw.trim()) ||
        (isPlainObject(raw) && Object.keys(raw).length === 0) ||
        (Array.isArray(raw) && raw.length === 0)
      if (empty) {
        return textResult(
          'workflow::validate 需要传入要校验的整张 prompt 图（nodeId → {class_type, inputs} 的对象），或传 templateId 自动读取模板图；不能为空/空白。' +
            '若你是在修改某个现有工作流，请先调用 workflow::list_templates + workflow::get_template 拿到该模板的图，' +
            '再用 workflow::patch_template 增量修改，最后可用 workflow::validate 传 templateId 校验（免回填整图），' +
            '或把改后的完整图传给 workflow::validate；不要用空字符串或空对象反复调用本工具。',
          true,
        )
      }
      if (typeof raw === 'string') {
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch (e) {
          return textResult(
            'workflow::validate 的 prompt 必须是对象图（nodeId → {class_type, inputs}），你传的是字符串且非 JSON：' +
              (e instanceof Error ? e.message : String(e)),
            true,
          )
        }
        const graph = asPrompt(parsed)
        return graph
          ? jsonResult(validateWorkflowPrompt(graph))
          : textResult('prompt 解析后不是对象图，请传 nodeId → { class_type, inputs } 的对象', true)
      }
      const graph = asPrompt(raw)
      if (!graph) return textResult('prompt 类型不受支持，请传对象图', true)
      return jsonResult(validateWorkflowPrompt(graph))
    },
  )

  register(
    def({
      name: 'workflow::save_template',
      usage:
        '把已经 workflow::validate 通过的图存成新模板供以后复用；要改现有模板用 workflow::patch_template / update_template，不要另存一份。',
      description: '将合法 prompt 图保存为用户工作流模板（出现在「工作流」页）。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          prompt: { type: 'object' },
        },
        required: ['name', 'prompt'],
      },
    }),
    async (args) => {
      const name = String(args.name ?? '').trim()
      if (!name) return textResult('name is required', true)
      const prompt = asPrompt(args.prompt)
      if (!prompt) return textResult('prompt 必须是对象', true)
      const t = await templates.create({
        name,
        description: typeof args.description === 'string' ? args.description.trim() : '',
        prompt,
      })
      return jsonResult(t)
    },
  )

  register(
    def({
      name: 'workflow::list_templates',
      usage:
        '要改或要跑某个现有模板、但手上没有 templateId 时先列一遍（q 可过滤名称/说明/id）；拿到 id 再 workflow::get_template 取整图。',
      description:
        '列出当前用户已保存的工作流模板（id / 名称 / 说明 / 更新时间）。修改模板前先调用以确认 templateId。',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '可选：按名称或说明关键词过滤' },
        },
      },
    }),
    async (args) => {
      const q = String(args.q ?? '')
        .trim()
        .toLowerCase()
      let list = await templates.list()
      if (q) {
        list = list.filter(
          (t) =>
            t.name.toLowerCase().includes(q) ||
            (t.description ?? '').toLowerCase().includes(q) ||
            t.id.toLowerCase().includes(q),
        )
      }
      return jsonResult(
        list.map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          updatedAt: t.updatedAt,
          nodeCount: Object.keys(t.prompt ?? {}).length,
          builtin: t.builtin === true,
        })),
      )
    },
  )

  register(
    def({
      name: 'workflow::get_template',
      usage:
        '要改某个模板时先取回整图再 patch / update；只想跑它可直接 workflow::run 传 templateId，不必取图。',
      description: '读取单个工作流模板的完整内容（含 prompt 图），用于在原模板上修改。',
      inputSchema: {
        type: 'object',
        properties: {
          templateId: { type: 'string', description: '模板 id（来自 workflow_list_templates）' },
        },
        required: ['templateId'],
      },
    }),
    async (args) => {
      const id = String(args.templateId ?? '').trim()
      if (!id) return textResult('templateId is required', true)
      const t = await templates.get(id)
      return t ? jsonResult(t) : textResult(`template not found: ${id}`, true)
    },
  )

  register(
    def({
      name: 'workflow::update_template',
      usage:
        '整体替换名称、说明或整张图时用；只动几个节点改用 workflow::patch_template，别重写整图。',
      description:
        '直接修改已有工作流模板（名称 / 说明 / prompt 图）。改图前建议先 workflow_get_template，再 workflow::validate，最后调用本工具写回。属于内置工具。',
      inputSchema: {
        type: 'object',
        properties: {
          templateId: { type: 'string', description: '要修改的模板 id' },
          name: { type: 'string', description: '可选：新名称' },
          description: { type: 'string', description: '可选：新说明' },
          prompt: { type: 'object', description: '可选：完整替换的 ComfyUI API prompt 图' },
        },
        required: ['templateId'],
      },
    }),
    async (args) => {
      const id = String(args.templateId ?? '').trim()
      if (!id) return textResult('templateId is required', true)
      if (args.name === undefined && args.description === undefined && args.prompt === undefined) {
        return textResult('至少提供 name / description / prompt 之一', true)
      }
      // `null` means "no change"; any other non-object would corrupt the graph.
      if (args.prompt != null && !isPlainObject(args.prompt)) {
        return textResult('prompt 必须是对象', true)
      }
      const updated = await templates.update(id, {
        ...(typeof args.name === 'string' ? { name: args.name } : {}),
        ...(typeof args.description === 'string' ? { description: args.description.trim() } : {}),
        ...(args.prompt != null ? { prompt: args.prompt as WorkflowPrompt } : {}),
      })
      return updated ? jsonResult(updated) : textResult(`template not found: ${id}`, true)
    },
  )

  register(
    def({
      name: 'workflow::patch_template',
      usage:
        '【批量/增量编辑】对已有工作流模板逐点打补丁（addNode/removeNode/renameNode/setInput/setLink/removeInput/updateNode），无需重建整张图。',
      description:
        '增量批量修改工作流模板的 prompt 图：以 ops 数组表达一系列逐点操作（addNode 增节点、removeNode 删节点、renameNode 改节点 id、setInput 设字面量、setLink 连边、removeInput 删输入、updateNode 批量改节点），一次调用可提交多个操作，模型无需每次传整张 prompt 图，避免空格占位与一次性全量改写。返回 applied/skipped/errors 与校验结果。',
      inputSchema: {
        type: 'object',
        properties: {
          templateId: { type: 'string', description: '要修改的模板 id' },
          ops: {
            type: 'array',
            description:
              '一组顺序执行的补丁操作。op 字段取值：addNode / removeNode / renameNode / setInput / setLink / removeInput / updateNode。',
            items: {
              type: 'object',
              properties: {
                op: {
                  type: 'string',
                  description:
                    '操作类型：addNode / removeNode / renameNode / setInput / setLink / removeInput / updateNode',
                },
                nodeId: { type: 'string', description: '目标节点 id（如 "1"）' },
                class_type: { type: 'string', description: 'addNode 用：节点 class_type' },
                inputs: { type: 'object', description: 'addNode/updateNode 用：节点 inputs' },
                title: { type: 'string', description: 'addNode/updateNode 用：可选节点标题' },
                onExists: { type: 'string', description: 'addNode 用：error(默认)/overwrite' },
                strict: { type: 'boolean', description: 'removeNode 用：下游仍引用时报错' },
                newId: { type: 'string', description: 'renameNode 用：新节点 id' },
                updateLinks: { type: 'boolean', description: 'renameNode 用：同时更新边引用' },
                field: { type: 'string', description: 'setInput/setLink/removeInput 用：字段名' },
                value: { description: 'setInput 用：字面量值' },
                src: { type: 'string', description: 'setLink 用：源节点 id' },
                slot: { type: 'number', description: 'setLink 用：源输出槽位，默认 0' },
                replaceAll: { type: 'boolean', description: 'updateNode 用：先清空 inputs' },
              },
              required: ['op', 'nodeId'],
            },
          },
          validateAfter: {
            type: 'boolean',
            description: '可选：补丁后是否立即校验整图（默认 true）',
          },
        },
        required: ['templateId', 'ops'],
      },
    }),
    async (args) => {
      const id = String(args.templateId ?? '').trim()
      if (!id) return textResult('templateId is required', true)
      const ops = args.ops
      if (!Array.isArray(ops) || ops.length === 0) {
        return textResult('ops 必须是非空数组', true)
      }
      const template = await templates.get(id)
      if (!template) return textResult(`template not found: ${id}`, true)
      try {
        const result = applyWorkflowPatch({ prompt: template.prompt, ops: ops as PatchOp[] })
        // Same rule as the web: a patch that does not validate is reported, not
        // written — otherwise one bad edit silently arms a template that only
        // fails at run time.
        if (result.validation && !result.validation.ok) {
          return jsonResult({
            ...result,
            note: '补丁已应用但校验未通过（见 validation），建议修正后重新 patch。',
          })
        }
        if (result.prompt) await templates.update(id, { prompt: result.prompt })
        return jsonResult(result)
      } catch (e) {
        return textResult(e instanceof Error ? e.message : String(e), true)
      }
    },
  )

  register(
    def({
      name: 'workflow::run',
      usage: '提交工作流 Run：图为 ComfyUI API prompt，或传 templateId 用其图运行。返回 run 摘要。',
      description:
        '提交工作流 Run：Agent 节点对话写入绑定会话。可用两种方式指定图：① 传 prompt（整张图对象）；② 传 templateId（自动读取该模板的图运行，免回填整图，推荐用于模型修改模板后运行）。sessionId 可省略，默认绑定当前对话会话。返回 run 摘要。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: '可选。省略时自动使用当前对话 sessionId' },
          templateId: {
            type: 'string',
            description:
              '可选。传模板 id 时自动读取该模板的 prompt 图运行（与 prompt 二选一，优先）。',
          },
          prompt: {
            type: 'object',
            description: '可选。整张 prompt 图对象（与 templateId 二选一）。',
          },
          memoryMb: { type: 'number' },
          timeoutSec: { type: 'number' },
          maxConcurrent: {
            type: 'number',
            description: '可选。全局并发上限：>0 时启用动态排队；0/缺省=同一层全并发。',
          },
        },
      },
    }),
    async (args, ctx) => {
      const sessionId = String(args.sessionId ?? '').trim() || String(ctx.sessionId ?? '').trim()
      if (!sessionId) {
        return textResult(
          'workflow::run: no sessionId in args and no current session in tool context',
          true,
        )
      }
      const templateId = String(args.templateId ?? '').trim()
      let prompt = asPrompt(args.prompt)
      let resources: WorkflowResources | undefined
      if (templateId) {
        const template = await templates.get(templateId)
        if (!template) return textResult(`template not found: ${templateId}`, true)
        // A trigger template is a mechanism's entry point, not a general
        // workflow: running it by hand would skip the design tree's fills and
        // reject every unit.
        if (template.trigger) {
          return textResult(
            `模板「${template.name}」只能由${template.trigger === 'design-tree' ? '设计树的「并行实现」' : '它的触发机制'}启动，不能手动运行`,
            true,
          )
        }
        prompt = template.prompt
        resources = template.resources
      }
      if (!prompt) {
        return textResult(
          'workflow::run 需要提供图：传 prompt（整张 prompt 图对象），或传 templateId（自动读取模板图，免回填整图）。二选一，不能都没有。',
          true,
        )
      }
      try {
        const summary = runs.start({
          sessionId,
          prompt,
          ...(templateId ? { templateId } : {}),
          resources: {
            ...resources,
            ...(typeof args.memoryMb === 'number' ? { memoryMb: args.memoryMb } : {}),
            ...(typeof args.timeoutSec === 'number' ? { timeoutSec: args.timeoutSec } : {}),
            ...(typeof args.maxConcurrent === 'number'
              ? { maxConcurrent: args.maxConcurrent }
              : {}),
          },
        })
        // Running a template is what binds it to the conversation — there is no
        // workflow page to click from yet, so this is the only honest moment
        // `fill_run` can rely on.
        if (templateId) bindings.set(sessionId, templateId)
        return jsonResult({ ...summary, hint: RUN_FOLLOW_UP })
      } catch (e) {
        return textResult(e instanceof Error ? e.message : String(e), true)
      }
    },
  )

  register(
    def({
      name: 'workflow::explore',
      usage:
        '用内置探索模板调查一段代码：定位 → 追踪 → 综合，结论带 file:line；完成后默认唤醒当前会话（忙则排队）。',
      description:
        '启动一次代码探索 Run。模板内置，使用 code::map 与 rg 做只读调查；depth=quick 只跑定位+综合，deep（默认）多一段调用链追踪。notify 默认 true：完成后把报告唤醒到当前会话，若会话正在运行则排队，不覆盖当前 turn。不修改任何文件。',
      inputSchema: {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            description: '要探索的主题/问题，例如「会话 memory 三级写入链路」',
          },
          depth: {
            type: 'string',
            enum: ['quick', 'deep'],
            description: 'quick = 两段式；deep（默认）= 三段式',
          },
          notify: {
            type: 'boolean',
            description: '完成后是否唤醒会话（默认 true；会话忙时自动排队）',
          },
        },
        required: ['topic'],
      },
    }),
    async (args, ctx) => {
      const topic = String(args.topic ?? '').trim()
      if (!topic) return textResult('workflow::explore: topic required', true)
      const sessionId = String(ctx.sessionId ?? '').trim()
      if (!sessionId) {
        return textResult('workflow::explore: no current session in tool context', true)
      }
      const templateId = args.depth === 'quick' ? EXPLORE_QUICK_TEMPLATE_ID : EXPLORE_TEMPLATE_ID
      const template = await templates.get(templateId)
      if (!template) {
        return textResult(
          `explore template missing: ${templateId} (workflow module may be partially loaded)`,
          true,
        )
      }
      // Node "1" is the topic input; every other node reads from it. Cloning
      // keeps the built-in template itself untouched for the next run.
      const prompt = structuredClone(template.prompt)
      const topicNode = prompt['1']
      if (!topicNode || topicNode.class_type !== 'InputText') {
        return textResult('explore template is malformed: node 1 must be InputText', true)
      }
      topicNode.inputs = { ...(topicNode.inputs ?? {}), text: topic }
      try {
        const summary = runs.start({
          sessionId,
          prompt,
          templateId,
          label: topic,
          resources: {
            ...(template.resources ?? {}),
            notify: args.notify === false ? 'none' : 'wake',
          },
        })
        bindings.set(sessionId, templateId)
        return jsonResult({ ok: true, templateId, run: { ...summary, hint: RUN_FOLLOW_UP } })
      } catch (e) {
        return textResult(e instanceof Error ? e.message : String(e), true)
      }
    },
  )

  register(
    def({
      name: 'workflow::fill_run',
      usage: '【模板填参专用】只填可编辑入参 fills（key 为 nodeId.field），系统用模板图提交 Run。',
      description:
        '【模板填参专用】当前会话已从工作流页绑定模板时使用：只填写可编辑入参 fills（key 为 nodeId.field），系统用模板图提交 Run。不要传完整 prompt，不要调用 workflow::run / workflow::validate。',
      inputSchema: {
        type: 'object',
        properties: {
          fills: {
            type: 'object',
            description: '槽位键 → 值。键格式 nodeId.field，例如 "1.text"',
            additionalProperties: true,
          },
          note: { type: 'string', description: '可选：填参说明（不写入图）' },
        },
        required: ['fills'],
      },
    }),
    async (args, ctx) => {
      const sessionId = String(ctx.sessionId ?? '').trim()
      if (!sessionId) {
        return textResult('workflow::fill_run requires sessionId in tool context', true)
      }
      const templateId = bindings.get(sessionId)
      if (!templateId) {
        return textResult(
          'workflow::fill_run: 当前会话未绑定工作流模板。请先用 workflow::run 传 templateId 运行一次该模板（或从「工作流」页运行）。',
          true,
        )
      }
      const template = await templates.get(templateId)
      if (!template) return textResult(`workflow::fill_run: 绑定的模板不存在: ${templateId}`, true)

      const fillsRaw = args.fills
      if (!isPlainObject(fillsRaw)) return textResult('workflow::fill_run: fills 必须是对象', true)
      const fills = fillsRaw
      const prompt = applyFills(template.prompt, fills)
      const slots = extractFillSlots(template.prompt)
      try {
        const summary = runs.start({
          sessionId,
          prompt,
          templateId: template.id,
          ...(template.resources ? { resources: template.resources } : {}),
        })
        return jsonResult({
          ...summary,
          templateId: template.id,
          templateName: template.name,
          appliedFills: fills,
          availableSlots: slots.map((s) => s.key),
          hint: RUN_FOLLOW_UP,
        })
      } catch (e) {
        return textResult(e instanceof Error ? e.message : String(e), true)
      }
    },
  )

  // Runs are the one thing a caller cannot observe from the submission result:
  // `workflow::run` deliberately returns the queued snapshot, so these two read
  // the live record back. Without them the only status surface is the desktop
  // pane, which the model cannot see.
  register(
    def({
      name: 'workflow::get_run',
      usage:
        'workflow::run 返回的是提交快照（status=queued），执行在后台继续；用它查终态、进度、节点与 outputs。runId 省略=本会话最新 Run。',
      description:
        '读取本会话某个工作流 Run 的当前状态、进度、节点与输出。runId 省略时返回本会话最新一次 Run；run 只存在宿主内存，宿主重启后不再可查。',
      inputSchema: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: '可选：Run id；省略=本会话最新一次' },
          includeOutputs: {
            type: 'boolean',
            description: '默认 true；false 时只返回状态与进度（outputs 正文可能很长）',
          },
        },
      },
    }),
    async (args, ctx) => {
      const sessionId = String(ctx.sessionId ?? '').trim()
      if (!sessionId) {
        return textResult('workflow::get_run requires sessionId in tool context', true)
      }
      const runId = String(args.runId ?? '').trim()
      const run = runId ? runs.get(runId) : runs.list(sessionId)[0]
      if (!run) {
        return textResult(
          runId
            ? `run not found: ${runId}（run 只存在宿主内存，重启后不可查）`
            : '本会话还没有工作流 Run',
          true,
        )
      }
      // A run belongs to one conversation; another session's id must not leak
      // its outputs just because the caller guessed a valid runId.
      if (run.sessionId !== sessionId) {
        return textResult(`run ${run.id} belongs to another session`, true)
      }
      const includeOutputs = args.includeOutputs !== false
      const { outputs, ...rest } = run
      return jsonResult({
        ...rest,
        ...(includeOutputs && outputs ? { outputs: clipOutputs(outputs) } : {}),
        hint:
          run.status === 'queued' || run.status === 'running'
            ? '仍在执行，稍后再查。'
            : '已到终态。',
      })
    },
  )

  register(
    def({
      name: 'workflow::list_runs',
      usage:
        '不确定 runId 时先列本会话的 Run（新的在前），再用 workflow::get_run 取详情；outputs 不在这里返回。',
      description:
        '列出本会话的工作流 Run：id、label/templateId、状态、进度、创建/结束时间与错误。新的在前。',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '最多返回几条，默认 10，上限 50' },
        },
      },
    }),
    async (args, ctx) => {
      const sessionId = String(ctx.sessionId ?? '').trim()
      if (!sessionId) {
        return textResult('workflow::list_runs requires sessionId in tool context', true)
      }
      const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 10)))
      const all = runs.list(sessionId)
      return jsonResult({
        total: all.length,
        runs: all.slice(0, limit).map((run) => ({
          id: run.id,
          status: run.status,
          ...(run.label ? { label: run.label } : {}),
          ...(run.templateId ? { templateId: run.templateId } : {}),
          ...(run.progress ? { progress: run.progress } : {}),
          createdAt: run.createdAt,
          ...(run.endedAt ? { endedAt: run.endedAt } : {}),
          ...(run.error ? { error: run.error } : {}),
        })),
        hint: '用 workflow::get_run 取某条 run 的节点与 outputs。',
      })
    },
  )

  // Pure utility — no state, exactly as on the web.
  register(
    def({
      name: 'workflow::build_link',
      usage:
        '手工拼 prompt.inputs 时把两条边连起来；能改模板就别手工拼图，用 workflow::patch_template 的 setLink。',
      description:
        '构造一条 ComfyUI 风格边引用 [srcNodeId, outputSlot]。用于组装 prompt.inputs 字段。',
      inputSchema: {
        type: 'object',
        properties: {
          src_node_id: { type: 'string' },
          slot: { type: 'number', description: '源节点输出槽位，从 0 起' },
        },
        required: ['src_node_id', 'slot'],
      },
    }),
    async (args) => {
      const src = String(args.src_node_id ?? '').trim()
      const slot = Number(args.slot)
      if (!src || !Number.isInteger(slot) || slot < 0) {
        return textResult('invalid src_node_id or slot', true)
      }
      return jsonResult({ link: [src, slot], hint: '将 link 写入目标节点 inputs 某字段' })
    },
  )
}

/** Removes every tool this module registered; used when the module unloads. */
export function unregisterWorkflowTools(host: BundledHost): void {
  for (const name of WORKFLOW_TOOL_NAMES) host.tools.unregister(name)
}

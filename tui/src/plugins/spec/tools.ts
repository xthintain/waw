/**
 * `spec::*` — the spec-kit surface the model works through.
 *
 * Four tools only, because the value of the port is the *index*, not a tool per
 * document: `spec::index` is the map, `spec::read` one section at a time,
 * `spec::write` one section at a time, `spec::new` the scaffold. The method for
 * each stage lives in the `waw-spec-*` skill books, named by the plan todo.
 */
import { jsonResult, textResult } from '../../agent/tools/_result.js'
import type { CallToolResult, ToolContext, ToolDefinition, ToolHandler } from '../../agent/types.js'
import { SPEC_STAGES } from './store.js'
import type { SpecService } from './service.js'

export const SPEC_TOOL_NAMES = ['spec::index', 'spec::read', 'spec::write', 'spec::new'] as const

const STAGE_LIST = SPEC_STAGES.join('|')

function fail(error: string): CallToolResult {
  return textResult(`spec: ${error}`, true)
}

export function specTools(service: SpecService): Array<[ToolDefinition, ToolHandler]> {
  const index: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::index',
      category: 'cmd',
      description:
        '规格索引（spec-kit）：列出 specs/ 下的 feature 与其产物（spec/plan/research/data-model/tasks/checklist/contracts），每项只给 id、标题、token 量与分节锚点——不返回正文。feature 省略时给工作区总览。做计划第一步先看索引，再按需 spec::read 读一节。',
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
        '规格索引：看有哪些 feature、每个产物的体量与分节。不返回正文；要内容用 spec::read 按 section 读。',
      source: 'builtin',
    },
    async (args): Promise<CallToolResult> => {
      const feature = typeof args.feature === 'string' ? args.feature : undefined
      const result = await service.index(feature)
      return result.ok ? jsonResult(result) : fail(result.error)
    },
  ]

  const read: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::read',
      category: 'cmd',
      description:
        '读规格产物的一节：feature（或 constitution）+ artifact（spec|plan|research|data-model|quickstart|tasks|checklist|contracts|任意 .md）+ section（spec::index 给的锚点）。不给 section 时返回全文（受 maxChars 限制），超过时用返回的 nextOffset 续读。一次只读当前阶段需要的那节。',
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', description: 'feature id；读 constitution 时可省略' },
          artifact: {
            type: 'string',
            description:
              'spec（默认）| plan | research | data-model | quickstart | tasks | checklist | constitution',
          },
          section: { type: 'string', description: '分节锚点（不带 #），省略读整篇' },
          offset: { type: 'number', description: '从此字符位置续读（用上次的 nextOffset）' },
          maxChars: { type: 'number', description: '本次最多返回字符数，默认 32000，上限 64000' },
        },
        required: [],
      },
      usage: '读规格的一节。先 spec::index 拿锚点，别整篇读。truncated=true 时用 nextOffset 续。',
      source: 'builtin',
    },
    async (args): Promise<CallToolResult> => {
      const result = await service.read({
        ...(typeof args.feature === 'string' ? { feature: args.feature } : {}),
        ...(typeof args.artifact === 'string' ? { artifact: args.artifact } : {}),
        ...(typeof args.section === 'string' ? { section: args.section } : {}),
        ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
        ...(typeof args.maxChars === 'number' ? { maxChars: args.maxChars } : {}),
      })
      return result.ok ? jsonResult(result) : fail(result.error)
    },
  ]

  const write: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::write',
      category: 'cmd',
      description:
        '写规格产物的一节：mode=replace 替换指定 section（需要 section），mode=append 追加到文末，mode=overwrite 整篇覆盖。首次写某产物用 overwrite。可带 stage（specify|clarify|plan|tasks|analyze|implement|verify）推进 feature 阶段。写完自动重建索引。',
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', description: 'feature id（constitution 可省略）' },
          artifact: { type: 'string', description: '要写的产物 id，如 spec / plan / tasks' },
          section: { type: 'string', description: 'replace 模式要替换的分节锚点' },
          content: {
            type: 'string',
            description: 'Markdown 正文；replace 时可省略 `## 标题`，会沿用原标题',
          },
          mode: { type: 'string', enum: ['replace', 'append', 'overwrite'] },
          stage: { type: 'string', description: `推进后的阶段：${STAGE_LIST}` },
        },
        required: ['artifact', 'content'],
      },
      usage:
        '把当前阶段的结果写回产物：spec/plan/tasks 一节一节写，写完索引自动更新。不要把整份文档重写一遍来改一节。',
      source: 'builtin',
    },
    async (args): Promise<CallToolResult> => {
      const result = await service.write({
        ...(typeof args.feature === 'string' ? { feature: args.feature } : {}),
        ...(typeof args.artifact === 'string' ? { artifact: args.artifact } : {}),
        ...(typeof args.section === 'string' ? { section: args.section } : {}),
        content: String(args.content ?? ''),
        ...(typeof args.mode === 'string'
          ? { mode: args.mode as 'replace' | 'append' | 'overwrite' }
          : {}),
        ...(typeof args.stage === 'string' ? { stage: args.stage } : {}),
      })
      return result.ok ? jsonResult(result) : fail(result.error)
    },
  ]

  const create: [ToolDefinition, ToolHandler] = [
    {
      name: 'spec::new',
      category: 'cmd',
      description:
        '开一个新规格（spec-kit）：在 specs/ 下建 <NNN>-<slug>/，从模板生成 spec.md，并初始化 .specify/（宪法 + 模板 + 索引）。返回 feature id；之后按 specify → clarify → plan → tasks → analyze → implement → verify 推进，每阶段写对应产物。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'feature 名称（会转成目录 slug）' },
          description: { type: 'string', description: '一句话描述，写进 spec.md 的 Input' },
        },
        required: ['name'],
      },
      usage: '新需求先 spec::new 建 feature，再 spec::write 写 spec；不要手建 specs 目录。',
      source: 'builtin',
    },
    async (args, _ctx: ToolContext): Promise<CallToolResult> => {
      const result = await service.create({
        name: String(args.name ?? ''),
        ...(typeof args.description === 'string' ? { description: args.description } : {}),
        ...(typeof args.stage === 'string' ? { stage: args.stage } : {}),
      })
      return result.ok ? jsonResult(result) : fail(result.error)
    },
  ]

  return [index, read, write, create]
}

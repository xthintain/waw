// skill_read：读随包技能书正文（知识，不是工具）。书随服务发布，只读、不登记进 plugin-hub。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler } from '@desktop/shared/tools/tool-registry'
import { readSkillBook } from '@desktop/agent/skill-books'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('skill-book', 'tool', 'basic')

export const skillReadTool: ToolDefinition = {
  name: 'skill::read',
  description:
    '读取随包技能书的正文（id 见系统提示「技能书」段）。书是知识，不是工具：不会执行，只返回 Markdown。只读当前阶段需要的那一本。',
  inputSchema: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: '技能书 id，如 waw-stage-locate / waw-stage-implement / waw-stage-verify',
      },
    },
    required: ['id'],
  },
  usage: '读技能书正文：skill::read { id }。进入新阶段时读对应那一本，读完按书中步骤做。',
  source: 'builtin',
}

export const skillReadHandler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
  const id = String(args.id ?? '').trim()
  log.info({ requestId: ctx.requestId, event: 'skill.read.start', id }, 'skill::read start')
  const result = readSkillBook(id)
  if (!result.ok) {
    log.warn(
      { requestId: ctx.requestId, event: 'skill.read.failed', id, err: result.error },
      'skill::read failed',
    )
    return { content: [{ type: 'text', text: result.error }], isError: true }
  }
  log.info(
    {
      requestId: ctx.requestId,
      event: 'skill.read.done',
      id: result.book.id,
      bytes: result.text.length,
    },
    'skill::read done',
  )
  return { content: [{ type: 'text', text: result.text }] }
}

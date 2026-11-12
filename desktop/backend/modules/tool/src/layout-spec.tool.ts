// ui::layout_spec：把正文版式契约（规则 + 渲染规格）交给模型按需查阅。
// 常驻 system 里只有规则；完整规格体积大、只在写长回答/文档时才需要。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler } from '@desktop/shared/tools/tool-registry'
import { BODY_LAYOUT_GUIDE } from '@desktop/agent/body-layout'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('layout-spec-tool', 'tool', 'basic')

export const LAYOUT_SPEC_TOOL = 'ui::layout_spec'

const USAGE = `写长回答、复盘、方案、文档类正文前调用一次，取回完整版式契约（元素规格 + 使用规则）。

返回内容固定（无需入参）：
- 规则：结论先行、证据与风险、标题层级、表格/代码/Mermaid/提示块/来源的用法；
- 规格：每种元素在渲染端的样子（字号行高间距仅供参考，不要写成样式）。

调用后按契约组织正文即可；短回答不必调用。`

export const layoutSpecTool: ToolDefinition = {
  name: LAYOUT_SPEC_TOOL,
  category: 'ui',
  description:
    'Return the body layout contract (element spec + usage rules) for long structured answers.',
  inputSchema: { type: 'object', properties: {}, required: [] },
  usage: USAGE,
  source: 'builtin',
}

export const layoutSpecHandler: ToolHandler = async (_args, ctx): Promise<CallToolResult> => {
  log.debug({ requestId: ctx.requestId, event: 'layout_spec.get' }, 'ui::layout_spec')
  return { content: [{ type: 'text', text: BODY_LAYOUT_GUIDE }] }
}

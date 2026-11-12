// ui::present：向用户展示任意内容并等待选择。画廊在隔离 iframe，模型可改皮肤。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolContext, ToolHandler } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('present-tool', 'tool', 'basic')

export const PRESENT_TOOL = 'ui::present'

const USAGE = `把要给人看的东西放进聊天主页面的隔离画廊（截图、文件、Mermaid、Markdown、自定义 HTML），等人选择。不要用弹窗；不要把大图/图源贴进正文。

排版 layout（默认：≤9 项用 nine 九宫格，否则 grid）：
- nine：三列方形宫格，适合 1–9 张图/卡片（超过 9 会往下排，仍三列）
- grid：自适应多列；list：单列；row：横向滑；custom：以 html 为主

隔离区（iframe sandbox，无父页 DOM/Cookie）：
- 默认皮肤已有 .waw-gallery / .waw-card / .waw-media / .is-selected
- css：追加到默认皮肤之后，可覆盖（禁止 url() / @import）
- html：替换画廊内部；写 {{cards}} 可套用默认卡片。可点元素必须带 data-present-id="<item.id>"
- 不要注入 script；宿主已处理点选与回传

items[].kind：image|file|mermaid|markdown|text|html
图/文件：path（工作区内）只预览，不复制、不移动、不进上传库；或 https url / dataUrl。html 项用 html 字段写卡片内部片段。
mode：pick_one（默认）/ pick_many / confirm。allowSkip 可跳过。
用户可能在画廊下写 comment：不符合意愿、都不选、只要某一张。工具结果里会带回 action/selected/comment，按 comment 调整后再展示。

九宫格示例：layout=nine，9 张 image。对比示例：layout=list 或 css 把 .waw-gallery 改成两列。`

export const presentTool: ToolDefinition = {
  name: PRESENT_TOOL,
  category: 'ui',
  description:
    'Show anything to the user in a sandboxed gallery (images, files, Mermaid, markdown, HTML) and wait for a selection. Default 3×3 (nine) grid; optional css/html restyles the iframe only.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Dialog title / what the user should do' },
      mode: {
        type: 'string',
        enum: ['pick_one', 'pick_many', 'confirm'],
        description: 'pick_one (default), pick_many, or confirm (view then continue)',
      },
      allowSkip: { type: 'boolean', description: 'If true, user may skip without selecting' },
      layout: {
        type: 'string',
        enum: ['nine', 'grid', 'list', 'row', 'custom'],
        description:
          'nine=3-column square cells; grid/list/row; custom=html-first. Default nine if ≤9 items.',
      },
      css: {
        type: 'string',
        description:
          'Extra CSS inside the sandbox after default skin. No url()/@import. Override .waw-card etc.',
      },
      html: {
        type: 'string',
        description:
          'Sandbox gallery inner HTML. Use {{cards}} to embed default cards. Clickable nodes need data-present-id.',
      },
      items: {
        type: 'array',
        description: 'Cards: image | file | mermaid | markdown | text | html',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Returned on selection; auto i1,i2… if omitted' },
            kind: {
              type: 'string',
              enum: ['image', 'file', 'mermaid', 'markdown', 'text', 'html'],
            },
            title: { type: 'string' },
            caption: { type: 'string' },
            path: { type: 'string', description: 'Workspace path for image/file' },
            url: { type: 'string', description: 'https image URL' },
            dataUrl: { type: 'string', description: 'data:image/(png|jpeg|gif|webp);base64,...' },
            mermaid: { type: 'string' },
            markdown: { type: 'string' },
            text: { type: 'string' },
            html: { type: 'string', description: 'kind=html card inner HTML (sanitized)' },
            filename: { type: 'string' },
          },
          required: ['kind'],
        },
      },
    },
    required: ['items'],
  },
  usage: USAGE,
  source: 'builtin',
}

export const presentHandler: ToolHandler = async (
  _args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<CallToolResult> => {
  log.warn(
    { requestId: ctx.requestId, event: 'present.fallback_called' },
    'ui::present fallback handler invoked (should be intercepted by runner)',
  )
  return {
    content: [
      {
        type: 'text',
        text: 'ui::present must be handled via HITL channel (AgentRunner + hitl_response)',
      },
    ],
    isError: true,
  }
}

/**
 * Present: show the human a gallery and wait for a choice.
 *
 * Web's `ui::present` (`services/agent-service/.../present.tool.ts`) is a HITL
 * tool: the model puts images / files / Mermaid / markdown / custom HTML on the
 * chat surface and blocks until the user picks. The TUI equivalent is a mechanism
 * that owns the SAME tool contract and asks the host for the one thing it cannot
 * build — a surface to draw on (`BundledPresent`).
 *
 * WHY IT IS A PLUGIN
 *
 * The tool's availability depends on the shell: a terminal has no gallery, a GUI
 * shell may. Declaring the module here keeps that decision out of the composition,
 * lets `/modules` show it, and means a future gallery is installed into the host
 * rather than wired through the kernel.
 *
 * DEGRADING HONESTLY
 *
 * A desktop build without a surface still offers the tool and refuses with the
 * reason. The model learns the truth and can fall back to text/paths; an absent
 * tool would instead make it retry a name that "should" exist, and a fake success
 * would be worse than either.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import type { ToolDefinition, ToolHandler } from '../../agent/types.js'
import { jsonResult, textResult } from '../../agent/tools/_result.js'
import { buildPresentRequest } from './validate.js'

export const PRESENT_MODULE_ID = 'present'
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

九宫格示例：layout=nine，9 张 image。对比示例：layout=list 或 css 把 .waw-gallery 改成两列。`

/** Schema copied verbatim from web `present.tool.ts`. */
const definition: ToolDefinition = {
  name: PRESENT_TOOL,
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
  category: 'ui',
}

export const presentPlugin: BundledPlugin = {
  name: PRESENT_MODULE_ID,
  summary: '画廊式展示与点选（ui::present），需要宿主提供画廊表面',
  factory(api, host) {
    // The terminal has no gallery. Not declaring the module is the honest shape:
    // there is nothing to switch because there is nothing that could work.
    if (host.mode !== 'desktop') return

    api.modules.declare({
      id: PRESENT_MODULE_ID,
      summary:
        '画廊展示（ui::present）：把图/文件/Mermaid/Markdown/HTML 放进隔离画廊并等待点选。没有画廊表面的宿主会明确拒绝。关掉即不再向模型提供该工具。',
      owns: { tools: [PRESENT_TOOL] },
    })

    const handler: ToolHandler = async (args, ctx) => {
      // Web validates before parking (buildPresentHitl): count caps, https-only
      // urls, a dataUrl whitelist, file stat + byte caps. Fail for the same
      // reasons a web model would read — the run never parks on a bad call.
      const built = buildPresentRequest(
        args,
        ctx.workspaceRoot ?? host.paths.workspaceRoot,
        ctx.sessionId,
      )
      if (!built.ok) return textResult(built.error, true)
      if (!host.present) {
        return jsonResult(
          {
            presented: false,
            error: 'no gallery HITL surface',
            itemCount: built.request.items.length,
            note: '该宿主还没有 ui::present 画廊；无法让用户点选。请改用文字/文件路径说明。',
          },
          true,
        )
      }
      try {
        const answer = await host.present(built.request, ctx.signal, ctx.sessionId)
        return jsonResult(answer)
      } catch (err) {
        return jsonResult(
          {
            presented: false,
            error: err instanceof Error ? err.message : String(err),
          },
          true,
        )
      }
    }

    const registered = host.tools.register(definition, handler)
    if (!registered.ok) {
      throw new Error(`ui::present could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      host.tools.unregister(PRESENT_TOOL)
    }
  },
}

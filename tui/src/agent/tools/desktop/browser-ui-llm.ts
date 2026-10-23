import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { runShell } from '../../run-shell.js'
import { jsonResult, textResult, unsupported } from '../_result.js'

const isWin = process.platform === 'win32'

const PRESENT_USAGE = `把要给人看的东西放进聊天主页面的隔离画廊（截图、文件、Mermaid、Markdown、自定义 HTML），等人选择。不要用弹窗；不要把大图/图源贴进正文。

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

export function registerDesktopBrowserUiLlmTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
): void {
  // Full browser-use CLI port from services/agent-service browser-use.tool.ts:
  // the script goes to the CLI on stdin, optional url is opened first.
  registry.upsert(
    {
      name: 'browser_use',
      description:
        '使用 browser-use CLI 自动化浏览器。传入 browser-use Python 脚本；可选 url 会先 new_tab。' +
        '截图请保存到工作区路径后，用 read_image 阅读图中文字。需本机已安装 browser-use 且 Chrome 开启远程调试。',
      inputSchema: {
        type: 'object',
        properties: {
          script: {
            type: 'string',
            description: 'browser-use Python 脚本体（可调用 new_tab、page_info、js 等）',
          },
          url: { type: 'string', description: '可选：执行 script 前先打开的 URL' },
          timeoutMs: { type: 'number', description: '超时毫秒，默认 120000' },
        },
        required: ['script'],
      },
      usage:
        '使用 browser-use CLI 自动化浏览器：script 为 Python 脚本，url 可选先打开。截图后用 read_image 读字。',
      source: 'builtin',
      category: 'browser',
    },
    async (args, ctx) => {
      const script = String(args.script ?? '').trim()
      const url = String(args.url ?? '').trim()
      if (!script && !url) return textResult('script or url is required', true)
      const prelude = url ? `new_tab(${JSON.stringify(url)})\nwait_for_load()\n` : ''
      const body = `${prelude}${script}\n`
      const cmd = process.env.BROWSER_USE_COMMAND?.trim() || 'browser-use'
      const timeoutMs =
        typeof args.timeoutMs === 'number'
          ? args.timeoutMs
          : Number(process.env.BROWSER_USE_TIMEOUT_MS ?? 120_000)
      const command = isWin
        ? `$__browser_use_script = @'\n${body}'@\n$__browser_use_script | & ${cmd}`
        : `${cmd} <<'PY'\n${body}PY`
      const result = await runShell({
        command,
        cwd: ports.workspaceRoot,
        timeoutMs,
        signal: ctx.signal,
        maxOutputBytes: 65_536,
      })
      const payload = {
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        truncated: result.truncated,
        stdout: result.stdout,
        stderr: result.stderr,
      }
      if (/command not found|not found/i.test(result.stderr)) {
        return jsonResult(
          {
            ...payload,
            hint: '安装 browser-use 或设置 BROWSER_USE_COMMAND；也可先用 install_plugin 安装 browser-use-mcp',
          },
          true,
        )
      }
      const isError = result.timedOut || (result.exitCode !== 0 && result.exitCode !== null)
      return jsonResult(payload, isError)
    },
  )

  // Schema copied verbatim from web present.tool.ts. The desktop shell has no
  // gallery/HITL surface yet, so the handler refuses explicitly instead of
  // silently pretending the user saw something.
  registry.upsert(
    {
      name: 'ui::present',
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
                id: {
                  type: 'string',
                  description: 'Returned on selection; auto i1,i2… if omitted',
                },
                kind: {
                  type: 'string',
                  enum: ['image', 'file', 'mermaid', 'markdown', 'text', 'html'],
                },
                title: { type: 'string' },
                caption: { type: 'string' },
                path: { type: 'string', description: 'Workspace path for image/file' },
                url: { type: 'string', description: 'https image URL' },
                dataUrl: {
                  type: 'string',
                  description: 'data:image/(png|jpeg|gif|webp);base64,...',
                },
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
      usage: PRESENT_USAGE,
      source: 'builtin',
      category: 'ui',
    },
    async (args) => {
      const items = Array.isArray(args.items) ? args.items : []
      if (items.length === 0) return textResult('items is required', true)
      return jsonResult(
        {
          presented: false,
          error: 'desktop has no gallery HITL surface',
          itemCount: items.length,
          note: '该项需要 web 端 ui::present 画廊；desktop 目前无法让用户点选。请改用文字/文件路径说明。',
        },
        true,
      )
    },
  )

  registry.upsert(
    {
      name: 'llm::list_models',
      category: 'llm',
      description:
        '列出当前 LLM Hub 已配置的全部模型。返回每条的 Hub id（给 cmd::subagent 的 task.modelId 用）、上游 modelId、供应商名、是否为当前 active。不含 API Key。',
      inputSchema: { type: 'object', properties: {} },
      usage:
        '派发 cmd::subagent 前先调用，用返回的 `id` 填 `task.modelId`（Hub UUID）。也可用上游 `modelId` 名，但 id 最稳。',
      source: 'builtin',
    },
    async () => {
      const models = ports.models.list().map((m) => ({
        id: m.id,
        modelId: m.modelId,
        label: null,
        providerId: 'tui',
        providerName: m.provider,
        active: m.active,
      }))
      return jsonResult({
        activeModelId: ports.config.llm.model,
        count: models.length,
        models,
      })
    },
  )

  registry.upsert(
    {
      name: 'cmd::scheduler',
      category: 'cmd',
      description:
        '设置定时器与目标任务：到时间自动唤醒当前对话执行目标任务（经服务端接口直接发送，不使用用户气泡）。action=schedule（默认）登记定时任务；action=cancel 取消；action=list 列出当前定时任务。到点若该会话已有运行中的对话，任务会自动入队排队（绝不覆盖、不丢失），等当前对话处理完再执行。',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['schedule', 'cancel', 'list'],
            description: 'schedule（默认）登记定时任务；cancel 取消（需 id）；list 列出全部。',
          },
          id: { type: 'string', description: '任务 id（自定义；缺省自动生成）。cancel 时必填。' },
          runAt: {
            type: 'string',
            description:
              'ISO 8601 触发时间（如 2026-08-29T13:30:00+08:00）或 epoch 毫秒字符串。与 delayMs 二选一。',
          },
          delayMs: {
            type: 'number',
            description: '相对延时毫秒（如 60000 = 1 分钟后）。与 runAt 二选一。',
          },
          intervalMs: {
            type: 'number',
            description: '重复间隔毫秒（可选；缺省一次性任务）。',
          },
          task: { type: 'string', description: '到点唤醒对话执行的目标任务描述。' },
        },
        required: [],
      },
      usage:
        '设置定时器与目标任务：每次到时间自动唤醒对话执行目标任务（不用用户气泡，经服务端接口直接发送）。到点若该会话有 run 在跑则入队排队、绝不覆盖。action=schedule/cancel/list。',
      source: 'builtin',
    },
    async () =>
      unsupported(
        'cmd::scheduler',
        'desktop 无 gateway 唤醒队列，定时任务无法在会话结束后继续触发。可用 shell::exec 配合 sleep 做短周期检查。',
      ),
  )

  registry.upsert(
    {
      name: 'cmd::subagent',
      category: 'cmd',
      description:
        '派发一个或多个隔离子 agent 执行子任务（复用 AgentRunner，子 agent 可用工具）。task.modelId 填 llm::list_models 返回的 Hub id（或上游模型名）。支持并发：传 tasks 数组并行执行；单个用 task。子 agent 隔离运行，不入主会话。background:true 后台派发（立即返回 runId，稍后用 action=status/wait 查询）；action=status|wait + runId 读后台结果。后台任务完成后会自动唤醒主对话续跑（无需手动轮询）。',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['run', 'status', 'wait'],
            description:
              'run（默认）派发；status 查询后台结果（非阻塞）；wait 等待后台完成并返回。',
          },
          task: {
            type: 'object',
            properties: {
              prompt: { type: 'string' },
              system: { type: 'string' },
              modelId: {
                type: 'string',
                description:
                  'LLM Hub 模型条目 id（llm::list_models 的 id）。也可用上游 model 名。省略则继承主对话模型。',
              },
              maxRounds: { type: 'number' },
            },
            required: ['prompt'],
          },
          tasks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                prompt: { type: 'string' },
                system: { type: 'string' },
                modelId: {
                  type: 'string',
                  description:
                    'LLM Hub 模型条目 id（llm::list_models 的 id）。也可用上游 model 名。省略则继承主对话模型。',
                },
                maxRounds: { type: 'number' },
              },
              required: ['prompt'],
            },
          },
          concurrency: { type: 'number', description: '并发数（默认并行全部）' },
          memoryMb: { type: 'number', description: '资源：内存上限 MB（可选）' },
          timeoutSec: { type: 'number', description: '资源：超时秒（可选）' },
          background: { type: 'boolean', description: 'true 则后台派发，立即返回 runId' },
          runId: { type: 'string', description: 'status/wait 查询用：后台任务 id' },
        },
        required: [],
      },
      usage:
        '派发隔离子 agent。派发前用 llm::list_models 取模型 Hub id，写入 task.modelId。未指定则继承本轮主对话模型。background:true 后台派发（立即返回 runId，完成后自动唤醒主对话）。',
      source: 'builtin',
    },
    async (args) => {
      const prompts: string[] = []
      if (args.task && typeof args.task === 'object') {
        const p = String((args.task as { prompt?: string }).prompt ?? '').trim()
        if (p) prompts.push(p)
      }
      if (Array.isArray(args.tasks)) {
        for (const t of args.tasks) {
          const p = String((t as { prompt?: string })?.prompt ?? '').trim()
          if (p) prompts.push(p)
        }
      }
      return jsonResult(
        {
          ok: false,
          error: 'cmd::subagent is unavailable in desktop mode (no nested AgentRunner)',
          taskCount: prompts.length,
          hint: 'desktop 宿主未内嵌嵌套 runner；请把任务拆入主对话，或改用 web 端 cmd::subagent。',
        },
        true,
      )
    },
  )
}

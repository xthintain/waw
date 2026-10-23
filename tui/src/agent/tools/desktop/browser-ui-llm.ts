import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { runShell } from '../../run-shell.js'
import { jsonResult, textResult } from '../_result.js'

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

export type SubagentTask = {
  id?: string
  prompt: string
  system?: string
  modelId?: string
  maxRounds?: number
}

export type SubagentResult = {
  id: string
  ok: boolean
  text?: string
  error?: string
}

type BackgroundRun = {
  runId: string
  status: 'running' | 'done' | 'error'
  results?: SubagentResult[]
  error?: string
  submittedAt: number
  finishedAt?: number
}

const BG_TTL_MS = 10 * 60 * 1000

function parseSubagentTasks(args: Record<string, unknown>): SubagentTask[] {
  const out: SubagentTask[] = []
  const one = args.task as Record<string, unknown> | undefined
  if (one && typeof one === 'object') {
    const prompt = String(one.prompt ?? '').trim()
    if (prompt) {
      out.push({
        ...(one.id ? { id: String(one.id) } : {}),
        prompt,
        ...(one.system ? { system: String(one.system) } : {}),
        ...(one.modelId ? { modelId: String(one.modelId) } : {}),
        ...(typeof one.maxRounds === 'number' ? { maxRounds: one.maxRounds } : {}),
      })
    }
  }
  if (Array.isArray(args.tasks)) {
    for (const raw of args.tasks) {
      const t = raw as Record<string, unknown>
      const prompt = String(t?.prompt ?? '').trim()
      if (!prompt) continue
      out.push({
        ...(t.id ? { id: String(t.id) } : {}),
        prompt,
        ...(t.system ? { system: String(t.system) } : {}),
        ...(t.modelId ? { modelId: String(t.modelId) } : {}),
        ...(typeof t.maxRounds === 'number' ? { maxRounds: t.maxRounds } : {}),
      })
    }
  }
  return out
}

export function registerDesktopBrowserUiLlmTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
): void {
  const backgroundRuns = new Map<string, BackgroundRun>()
  const sweepBackground = (): void => {
    const now = Date.now()
    for (const [id, run] of backgroundRuns) {
      if (run.finishedAt && now - run.finishedAt > BG_TTL_MS) backgroundRuns.delete(id)
    }
  }
  const runTasks = async (
    tasks: SubagentTask[],
    concurrency: number,
    signal: AbortSignal,
  ): Promise<SubagentResult[]> => {
    const results = new Array<SubagentResult>(tasks.length)
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < tasks.length) {
        const i = next++
        const task = tasks[i]!
        const id = task.id ?? `sub-${i + 1}`
        if (signal.aborted) {
          results[i] = { id, ok: false, error: 'aborted' }
          continue
        }
        const out = await ports.subagent.run(
          {
            prompt: task.prompt,
            system: task.system,
            modelId: task.modelId,
            maxRounds: task.maxRounds,
          },
          signal,
        )
        results[i] = {
          id,
          ok: out.ok,
          ...(out.text ? { text: out.text } : {}),
          ...(out.error ? { error: out.error } : {}),
        }
      }
    }
    const n = Math.max(1, Math.min(concurrency, tasks.length))
    await Promise.all(Array.from({ length: n }, worker))
    return results
  }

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
        '设置定时器与目标任务：到时间自动唤醒创建任务的会话执行目标任务。action=schedule（默认）登记定时任务；action=cancel 取消；action=list 列出当前定时任务。到点若该会话已有运行中的对话，任务会自动入队排队（绝不覆盖、不丢失），等当前对话处理完再执行。desktop 在 TUI host 进程内用定时器实现，host 关闭后不再触发。',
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
        '设置定时器与目标任务：每次到时间自动唤醒创建任务的会话执行目标任务。到点若该会话有 run 在跑则入队排队、绝不覆盖。action=schedule/cancel/list。desktop 为进程内定时器，host 关闭即失效。',
      source: 'builtin',
    },
    async (args, ctx) => {
      const action = String(args.action ?? 'schedule').trim() || 'schedule'
      if (action === 'cancel') {
        const id = String(args.id ?? '').trim()
        if (!id) return textResult('scheduler cancel: id required', true)
        return jsonResult({ action: 'cancel', id, removed: ports.scheduler.cancel(id) })
      }
      if (action === 'list') {
        const jobs = ports.scheduler.list()
        return jsonResult({ action: 'list', count: jobs.length, jobs })
      }
      const task = String(args.task ?? '').trim()
      if (!task) return textResult('scheduler: task required', true)
      let runAt: number | undefined
      if (typeof args.delayMs === 'number' && args.delayMs > 0) {
        runAt = Date.now() + args.delayMs
      } else if (typeof args.runAt === 'string' && args.runAt.trim()) {
        const raw = args.runAt.trim()
        const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw)
        if (!Number.isFinite(ms)) {
          return textResult('scheduler: 无法解析 runAt，需 ISO 8601 或 epoch ms', true)
        }
        runAt = ms
      }
      if (runAt === undefined) {
        return textResult('scheduler: 需要 task + runAt(ISO/epoch) 或 delayMs', true)
      }
      const intervalMs =
        typeof args.intervalMs === 'number' && args.intervalMs > 0 ? args.intervalMs : undefined
      try {
        const job = ports.scheduler.schedule({
          ...(args.id ? { id: String(args.id) } : {}),
          task,
          runAt,
          ...(intervalMs ? { intervalMs } : {}),
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
        })
        return jsonResult({ action: 'schedule', job })
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    },
  )

  registry.upsert(
    {
      name: 'cmd::subagent',
      category: 'cmd',
      description:
        '派发一个或多个隔离子 agent 执行子任务（子 agent 使用与主对话相同的工具，独立历史）。task.modelId 仅支持当前 active 模型。支持并发：传 tasks 数组并行执行；单个用 task。子 agent 隔离运行，不入主会话、不写会话文件。background:true 后台派发（立即返回 runId，稍后用 action=status/wait 查询）；action=status|wait + runId 读后台结果。desktop 后台任务不自动唤醒主对话，请主动查询。desktop 在进程内运行，不提供 memoryMb/timeoutSec 资源配额；用 task.maxRounds 限制子 agent 轮数。',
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
          background: { type: 'boolean', description: 'true 则后台派发，立即返回 runId' },
          runId: { type: 'string', description: 'status/wait 查询用：后台任务 id' },
        },
        required: [],
      },
      usage:
        '派发隔离子 agent。未指定 modelId 则继承当前 active 模型；desktop 只支持 active 模型。background:true 后台派发（立即返回 runId），完成后用 action=status/wait 查询（不自动唤醒）。',
      source: 'builtin',
    },
    async (args, ctx) => {
      const action = String(args.action ?? 'run').trim() || 'run'
      const runId = String(args.runId ?? '').trim()
      if (action === 'status' || action === 'wait') {
        if (!runId) return textResult('subagent status/wait: runId required', true)
        sweepBackground()
        let run = backgroundRuns.get(runId)
        if (!run) return jsonResult({ action, runId, status: 'not_found' })
        if (action === 'wait' && run.status === 'running') {
          const deadline = Date.now() + 50_000
          while (Date.now() < deadline && run.status === 'running' && !ctx.signal.aborted) {
            await new Promise((r) => setTimeout(r, 300))
          }
          run = backgroundRuns.get(runId)
        }
        if (!run) return jsonResult({ action, runId, status: 'not_found' })
        return jsonResult({
          action,
          runId,
          status: run.status,
          results: run.results,
          error: run.error,
        })
      }

      const tasks = parseSubagentTasks(args)
      if (tasks.length === 0) {
        return textResult('subagent: 至少需要一个 task.prompt 或 tasks[]', true)
      }
      const concurrency =
        typeof args.concurrency === 'number' && args.concurrency > 0
          ? args.concurrency
          : tasks.length

      if (args.background === true) {
        // Background runs use their own controller so the parent run's abort
        // does not kill them (web behaves the same way).
        const id = crypto.randomUUID()
        const abort = new AbortController()
        const record: BackgroundRun = {
          runId: id,
          status: 'running',
          submittedAt: Date.now(),
        }
        backgroundRuns.set(id, record)
        void runTasks(tasks, concurrency, abort.signal)
          .then((results) => {
            record.status = results.every((r) => r.ok) ? 'done' : 'error'
            record.results = results
            record.finishedAt = Date.now()
            sweepBackground()
          })
          .catch((err) => {
            record.status = 'error'
            record.error = err instanceof Error ? err.message : String(err)
            record.finishedAt = Date.now()
          })
        return jsonResult({
          action: 'run',
          background: true,
          runId: id,
          submitted: true,
          count: tasks.length,
        })
      }

      try {
        const results = await runTasks(tasks, concurrency, ctx.signal)
        return jsonResult({ count: results.length, results })
      } catch (err) {
        return textResult(
          `subagent 失败: ${err instanceof Error ? err.message : String(err)}`,
          true,
        )
      }
    },
  )
}

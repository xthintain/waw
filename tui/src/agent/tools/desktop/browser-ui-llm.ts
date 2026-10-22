import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { runShell } from '../../run-shell.js'
import { jsonResult, textResult, unsupported } from '../_result.js'

export function registerDesktopBrowserUiLlmTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
): void {
  registry.upsert(
    {
      name: 'browser_use',
      description: '驱动本机浏览器/CLI（desktop：探测 browser-use / chromium）。',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          url: { type: 'string' },
        },
      },
      source: 'builtin',
      category: 'browser',
    },
    async (args, ctx) => {
      const url = typeof args.url === 'string' ? args.url : ''
      const probe = await runShell({
        command:
          'command -v browser-use || command -v google-chrome-stable || command -v chromium || true',
        cwd: ports.workspaceRoot,
        signal: ctx.signal,
        timeoutMs: 5_000,
      })
      if (!probe.stdout.trim()) {
        return textResult('未找到 browser-use / chrome / chromium。', true)
      }
      return jsonResult({
        ok: true,
        binary: probe.stdout.trim().split('\n')[0],
        action: args.action ?? 'probe',
        url,
        note: 'desktop 已探测浏览器；完整 browser-use 协议后续增强。',
      })
    },
  )

  registry.upsert(
    {
      name: 'ui::present',
      description: '向用户展示卡片/产物（desktop：写入结果文本，依赖 HITL/UI 后续渲染）。',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          body: { type: 'string' },
          kind: { type: 'string' },
        },
      },
      source: 'builtin',
      category: 'ui',
    },
    async (args) =>
      jsonResult({
        presented: true,
        title: args.title ?? '',
        body: String(args.body ?? '').slice(0, 4000),
        kind: args.kind ?? 'card',
        note: 'desktop 以工具结果形式回传；完整 gallery HITL 可后续接入。',
      }),
  )

  registry.upsert(
    {
      name: 'llm::list_models',
      description: '列出 TUI 当前配置模型（desktop 目录）。',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
      category: 'llm',
    },
    async () =>
      jsonResult({
        activeModelId: ports.config.llm.model,
        count: ports.models.list().length,
        models: ports.models.list(),
      }),
  )

  registry.upsert(
    {
      name: 'cmd::scheduler',
      description: '周期性任务（desktop：本机说明，无 gateway ActionQueue）。',
      inputSchema: {
        type: 'object',
        properties: {},
      },
      source: 'builtin',
      category: 'cmd',
    },
    async () =>
      unsupported(
        'cmd::scheduler',
        'desktop 无 gateway 唤醒队列。可用 shell::exec 配合 sleep 做短周期检查。',
      ),
  )

  registry.upsert(
    {
      name: 'cmd::subagent',
      description: '派发子 agent（desktop：简化——返回指引，完整嵌套 run 后续接入）。',
      inputSchema: {
        type: 'object',
        properties: {},
      },
      source: 'builtin',
      category: 'cmd',
    },
    async (args) => {
      const prompt =
        typeof args.task === 'object' && args.task && 'prompt' in args.task
          ? String((args.task as { prompt?: string }).prompt ?? '')
          : ''
      return jsonResult(
        {
          ok: false,
          error: 'cmd::subagent 在 desktop 模式暂未嵌套 runAgent。请把任务拆入主对话，或稍后升级。',
          promptPreview: prompt.slice(0, 200),
        },
        true,
      )
    },
  )
}

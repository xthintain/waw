import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { runShell, shellQuote } from '../../run-shell.js'
import { jsonResult, textResult } from '../_result.js'

const isWin = process.platform === 'win32'
const MAX_SCRIPT_CHARS = 100_000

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
      if (body.length > MAX_SCRIPT_CHARS) {
        return textResult(
          `browser_use script too large (${body.length} > ${MAX_SCRIPT_CHARS} characters)`,
          true,
        )
      }
      const cmd = process.env.BROWSER_USE_COMMAND?.trim() || 'browser-use'
      const timeoutMs =
        typeof args.timeoutMs === 'number'
          ? args.timeoutMs
          : Number(process.env.BROWSER_USE_TIMEOUT_MS ?? 120_000)
      // The script never appears on the command line: it is written to a fresh
      // temp directory and fed to the CLI as a file (stdin redirection), so a
      // heredoc / here-string delimiter in the model's script cannot end the
      // construct and run host shell commands.
      const dir = await mkdtemp(join(tmpdir(), 'waw-browser-use-'))
      const scriptPath = join(dir, 'script.py')
      try {
        await writeFile(scriptPath, body, { encoding: 'utf8', mode: 0o600 })
        const quotedPath = shellQuote(scriptPath, isWin ? 'pwsh' : 'posix')
        const command = isWin
          ? `Get-Content -Raw -LiteralPath ${quotedPath} | & ${cmd}`
          : `${cmd} < ${quotedPath}`
        const result = await runShell({
          command,
          cwd: ports.rootFor(ctx.sessionId),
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
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }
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
}

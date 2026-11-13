// browser_use：通过 browser-use CLI 驱动本机 Chrome（CDP）。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import { runShell } from '@desktop/shared/run-shell'
import type { ToolHandler } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('browser-use', 'tool', 'basic')

const isWin = process.platform === 'win32'

export const browserUseTool: ToolDefinition = {
  name: 'browser_use',
  description:
    '使用 browser-use CLI 自动化浏览器。传入 browser-use Python 脚本；可选 url 会先 new_tab。' +
    '截图请保存到工作区路径后用 read_image 查看。需本机已安装 browser-use 且 Chrome 开启远程调试。',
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
  source: 'builtin',
}

function resolveBrowserUseCommand(): string {
  return process.env.BROWSER_USE_COMMAND?.trim() || 'browser-use'
}

function buildScriptBody(args: Record<string, unknown>): string {
  const script = String(args.script ?? '').trim()
  const url = args.url ? String(args.url).trim() : ''
  const prelude = url ? `new_tab(${JSON.stringify(url)})\nwait_for_load()\n` : ''
  return `${prelude}${script}\n`
}

export const browserUseHandler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
  const script = String(args.script ?? '').trim()
  log.info(
    { requestId: ctx.requestId, event: 'browser_use.start', hasUrl: Boolean(args.url) },
    'browser_use start',
  )
  const t0 = Date.now()
  if (!script && !args.url) {
    log.warn(
      {
        requestId: ctx.requestId,
        event: 'browser_use.failed',
        ms: Date.now() - t0,
        reason: 'no script/url',
      },
      'browser_use no script or url',
    )
    return { content: [{ type: 'text', text: 'script or url is required' }], isError: true }
  }

  const body = buildScriptBody(args)
  const cmd = resolveBrowserUseCommand()
  const timeoutMs =
    typeof args.timeoutMs === 'number'
      ? args.timeoutMs
      : Number(process.env.BROWSER_USE_TIMEOUT_MS ?? 120_000)

  // 脚本经 stdin 传给 browser-use：POSIX bash heredoc；win32 用 pwsh 单引号 here-string 管道（`<<` 在 pwsh 无此语法）
  const command = isWin
    ? `$__browser_use_script = @'\n${body}'@\n$__browser_use_script | & ${cmd}`
    : `${cmd} <<'PY'\n${body}PY`
  const result = await runShell({
    command,
    timeoutMs,
    signal: ctx.signal,
    maxOutputBytes: 65_536,
    cgroupPath: ctx.cgroupPath,
    systemdSlice: ctx.systemdSlice,
  })

  const payload = {
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    truncated: result.truncated,
    stdout: result.stdout,
    stderr: result.stderr,
  }

  if (result.stderr.includes('command not found') || result.stderr.includes('not found')) {
    log.warn(
      {
        requestId: ctx.requestId,
        event: 'browser_use.failed',
        ms: Date.now() - t0,
        reason: 'command not found',
      },
      'browser_use command not found',
    )
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ...payload,
              hint: '安装 browser-use 或设置 BROWSER_USE_COMMAND；也可先用 install_plugin 安装 browser-use-mcp',
            },
            null,
            2,
          ),
        },
      ],
      isError: true,
    }
  }

  const isError = result.timedOut || (result.exitCode !== 0 && result.exitCode !== null)
  log.info(
    {
      requestId: ctx.requestId,
      event: 'browser_use.done',
      ms: Date.now() - t0,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      isError,
    },
    'browser_use done',
  )
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError,
  }
}

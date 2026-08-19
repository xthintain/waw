// envd_manage：管理本地自托管 E2B 的 envd 容器（拉起/停止/重启/状态/日志）。
// 复用 runShell 调用 docker。子操作为白名单式固定 action，不暴露任意命令。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { runShell } from '../../shared/run-shell'

/** envd 容器名（与 docker run --name envd 对齐） */
export const ENVD_CONTAINER = 'envd'
/** envd 镜像名 */
export const ENVD_IMAGE = 'envd-debug'
/** envd 对外端口（SDK debug 模式直连） */
export const ENVD_PORT = '49983'

export const ENVD_ACTIONS = ['status', 'start', 'stop', 'restart', 'logs'] as const

export interface EnvdManageOpts {
  container?: string
  image?: string
  port?: string
  /** docker 二进制名（默认 docker） */
  dockerCmd?: string
  /** 注入命令执行器（单测 mock；缺省用 runShell 调 docker） */
  exec?: EnvdExec
}

export const envdManageTool: ToolDefinition = {
  name: 'envd_manage',
  description:
    '管理本地自托管 E2B 的 envd Docker 容器：start（拉起/创建）、stop（停止）、restart（重启）、status（状态）、logs（日志）。envd 是 E2B 沙箱内的运行时守护进程，SDK debug 模式直连其端口。',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [...ENVD_ACTIONS],
        description: 'status=查询; start=拉起; stop=停止; restart=重启; logs=查看日志',
      },
      tail: { type: 'number', description: 'logs：显示末尾 N 行（默认 50）' },
    },
    required: ['action'],
  },
  source: 'builtin',
}

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

function buildCommand(action: string, opts: EnvdManageOpts, tail?: number): string {
  const docker = opts.dockerCmd ?? 'docker'
  const container = opts.container ?? ENVD_CONTAINER
  const image = opts.image ?? ENVD_IMAGE
  const port = opts.port ?? ENVD_PORT
  switch (action) {
    case 'status':
      return `${docker} ps -a --filter name=${container} --format '{{.Names}} | {{.Status}} | {{.Image}}'`
    case 'start':
      // 已存在则 start，否则 run 创建
      return `${docker} start ${container} 2>/dev/null || ${docker} run -d --name ${container} -p ${port}:${port} -i ${image} /usr/bin/envd -isnotfc -verbose`
    case 'stop':
      return `${docker} stop ${container}`
    case 'restart':
      return `${docker} restart ${container}`
    case 'logs':
      return `${docker} logs --tail ${typeof tail === 'number' && tail > 0 ? tail : 50} ${container}`
    default:
      return ''
  }
}

/** 注入的 exec 签名（单测 mock 用）。 */
export type EnvdExec = (
  command: string,
) => Promise<{ stdout: string; stderr: string; exitCode: number | null }>

/** 构建 handler：exec 可注入（单测 mock 掉 runShell）。 */
export function createEnvdManageHandler(opts: EnvdManageOpts = {}): ToolHandler {
  const run: EnvdExec = opts.exec
    ? opts.exec
    : (command) => runShell({ command, timeoutMs: 60_000 })
  return async (args): Promise<CallToolResult> => {
    const action = String(args.action ?? '').trim()
    if (!action || !(ENVD_ACTIONS as readonly string[]).includes(action)) {
      return textResult(`action 必须为 ${ENVD_ACTIONS.join(' | ')}`, true)
    }
    const command = buildCommand(
      action,
      opts,
      typeof args.tail === 'number' ? args.tail : undefined,
    )
    try {
      const result = await run(command)
      const isError = result.exitCode !== 0 && result.exitCode !== null
      return textResult(
        {
          action,
          container: opts.container ?? ENVD_CONTAINER,
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
        },
        isError,
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return textResult({ action, error: msg }, true)
    }
  }
}

export function registerEnvdManageTool(registry: ToolRegistry, opts?: EnvdManageOpts): void {
  registry.register(
    {
      ...envdManageTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createEnvdManageHandler(opts),
  )
}

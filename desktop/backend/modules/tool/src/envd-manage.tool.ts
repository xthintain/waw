// envd_manage：管理本地自托管 E2B 的 envd Docker 容器（拉起/停止/重启/状态/日志）。
// 直接经 dockerode 调 Docker Engine API（unix socket /var/run/docker.sock），不经 shell 拼 docker 命令。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('envd-manage', 'tool', 'basic')

/** envd 容器名（与 docker run --name envd 对齐） */
export const ENVD_CONTAINER = 'envd'
/** envd 镜像名 */
export const ENVD_IMAGE = 'envd-debug'
/** envd 对外端口（SDK debug 模式直连） */
export const ENVD_PORT = '49983'
/** envd 容器内启动命令 */
export const ENVD_CMD = ['/usr/bin/envd', '-isnotfc', '-verbose']
/** docker unix socket 路径（POSIX） */
export const DEFAULT_DOCKER_SOCKET = '/var/run/docker.sock'

/** 平台默认 docker socket：POSIX unix socket；Windows named pipe（dockerode 直连 Docker Desktop/引擎） */
export function defaultDockerSocket(): string {
  return process.platform === 'win32' ? '//./pipe/docker_engine' : DEFAULT_DOCKER_SOCKET
}

export const ENVD_ACTIONS = ['status', 'start', 'stop', 'restart', 'logs'] as const

export interface EnvdManageOpts {
  container?: string
  image?: string
  port?: string
  /** docker socket 路径（默认 /var/run/docker.sock） */
  socketPath?: string
  /** 注入 dockerode（单测 mock；缺省用真实 dockerode 连 socket） */
  docker?: EnvdDockerLike
}

/** 仅声明工具用到的 dockerode 子集，便于单测 mock。 */
export interface EnvdDockerLike {
  listContainers(opts: {
    all: boolean
    filters?: unknown
  }): Promise<Array<{ Id: string; Names: string[]; State: string; Image: string; Status: string }>>
  createContainer(opts: {
    name: string
    Image: string
    ExposedPorts?: Record<string, Record<string, unknown>>
    HostConfig?: {
      PortBindings?: Record<string, Array<{ HostPort: string }>>
    }
    Cmd?: string[]
    AttachStdin?: boolean
    OpenStdin?: boolean
    Tty?: boolean
  }): Promise<{ id: string; start(): Promise<void> }>
  getContainer(id: string): {
    start(opts?: unknown): Promise<void>
    stop(opts?: unknown): Promise<void>
    restart(opts?: unknown): Promise<void>
    inspect(): Promise<{
      State?: { Running?: boolean; Status?: string }
      Config?: { Image?: string }
    }>
    logs(opts: { stdout: boolean; stderr: boolean; tail: number }): Promise<Buffer | string>
  }
}

export const envdManageTool: ToolDefinition = {
  name: 'sandbox::envd',
  description:
    '管理本地自托管 E2B 的 envd Docker 容器：start（拉起/创建）、stop（停止）、restart（重启）、status（状态）、logs（日志）。envd 是 E2B 沙箱内的运行时守护进程，SDK debug 模式直连其端口。经 Docker Engine API（dockerode）操作，不经 shell。',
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
  usage: '管理本地自托管 E2B 的 envd Docker 容器：status/start/stop/restart/logs。',
  source: 'builtin',
}

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

/** 默认 dockerode：连 unix socket。动态 import 以便单测不加载真实 dockerode。 */
async function defaultDocker(socketPath: string): Promise<EnvdDockerLike> {
  const Docker = (await import('dockerode')).default
  return new Docker({ socketPath }) as unknown as EnvdDockerLike
}

/** 将 dockerode logs 返回的 Buffer/string 规整为文本。 */
function collectLogs(data: Buffer | string): string {
  if (typeof data === 'string') return data
  return Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
}

/** 构建 handler：docker 可注入（单测 mock），缺省用 dockerode 连 socket。 */
export function createEnvdManageHandler(opts: EnvdManageOpts = {}): ToolHandler {
  const containerName = opts.container ?? ENVD_CONTAINER
  const image = opts.image ?? ENVD_IMAGE
  const port = opts.port ?? ENVD_PORT
  const socketPath = opts.socketPath ?? defaultDockerSocket()
  const dockerP = opts.docker ? Promise.resolve(opts.docker) : defaultDocker(socketPath)

  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const action = String(args.action ?? '').trim()
    log.info(
      {
        requestId,
        event: 'envd_manage.start',
        action: action || undefined,
        container: containerName,
      },
      'sandbox::envd start',
    )
    const t0 = Date.now()
    if (!action || !(ENVD_ACTIONS as readonly string[]).includes(action)) {
      log.warn(
        {
          requestId,
          event: 'envd_manage.failed',
          ms: Date.now() - t0,
          action: action || undefined,
          reason: 'invalid action',
        },
        'sandbox::envd invalid action',
      )
      return textResult(`action 必须为 ${ENVD_ACTIONS.join(' | ')}`, true)
    }
    try {
      const docker = await dockerP
      let result: CallToolResult
      switch (action) {
        case 'status': {
          const containers = await docker.listContainers({ all: true })
          const c = containers.find((x) =>
            x.Names?.some((n) => n === `/${containerName}` || n === containerName),
          )
          if (!c) {
            result = textResult({ action, container: containerName, running: false, exists: false })
            break
          }
          result = textResult({
            action,
            container: containerName,
            id: c.Id,
            state: c.State,
            status: c.Status,
            image: c.Image,
            running: c.State === 'running',
          })
          break
        }
        case 'start': {
          const containers = await docker.listContainers({ all: true })
          const exists = containers.find((x) =>
            x.Names?.some((n) => n === `/${containerName}` || n === containerName),
          )
          if (exists) {
            await docker.getContainer(exists.Id).start()
            result = textResult({ action, container: containerName, created: false, started: true })
            break
          }
          const created = await docker.createContainer({
            name: containerName,
            Image: image,
            ExposedPorts: { [`${port}/tcp`]: {} },
            HostConfig: {
              PortBindings: { [`${port}/tcp`]: [{ HostPort: port }] },
            },
            Cmd: ENVD_CMD,
            AttachStdin: true,
            OpenStdin: true,
            Tty: true,
          })
          await created.start()
          result = textResult({ action, container: containerName, created: true, started: true })
          break
        }
        case 'stop': {
          const containers = await docker.listContainers({ all: true })
          const c = containers.find((x) =>
            x.Names?.some((n) => n === `/${containerName}` || n === containerName),
          )
          if (!c) {
            result = textResult({ action, container: containerName, running: false, exists: false })
            break
          }
          await docker.getContainer(c.Id).stop()
          result = textResult({ action, container: containerName, stopped: true })
          break
        }
        case 'restart': {
          const containers = await docker.listContainers({ all: true })
          const c = containers.find((x) =>
            x.Names?.some((n) => n === `/${containerName}` || n === containerName),
          )
          if (!c) {
            result = textResult({ action, container: containerName, running: false, exists: false })
            break
          }
          await docker.getContainer(c.Id).restart()
          result = textResult({ action, container: containerName, restarted: true })
          break
        }
        case 'logs': {
          const containers = await docker.listContainers({ all: true })
          const c = containers.find((x) =>
            x.Names?.some((n) => n === `/${containerName}` || n === containerName),
          )
          if (!c) {
            result = textResult({ action, container: containerName, exists: false }, true)
            break
          }
          const raw = await docker.getContainer(c.Id).logs({
            stdout: true,
            stderr: true,
            tail: typeof args.tail === 'number' && args.tail > 0 ? args.tail : 50,
          })
          const text = collectLogs(raw)
          result = textResult({ action, container: containerName, logs: text })
          break
        }
        default:
          result = textResult(`unsupported action: ${action}`, true)
      }
      log.info(
        {
          requestId,
          event: 'envd_manage.done',
          ms: Date.now() - t0,
          action,
          container: containerName,
          isError: Boolean(result.isError),
        },
        'sandbox::envd done',
      )
      return result
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error(
        {
          requestId,
          event: 'envd_manage.failed',
          ms: Date.now() - t0,
          action,
          container: containerName,
          err: msg,
        },
        'sandbox::envd failed',
      )
      return textResult({ action, container: containerName, error: msg }, true)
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

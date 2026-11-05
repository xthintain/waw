import type { ToolRegistry } from '../../tool-registry.js'
import { runShell } from '../../run-shell.js'
import { jsonResult, textResult, unsupported } from '../_result.js'
import { resolveDesktopRoot, type DesktopRoot } from './root.js'

const ENVD_CONTAINER = 'envd'
const ENVD_IMAGE = 'envd-debug'
const ENVD_PORT = '49983'
const ENVD_CMD = ['/usr/bin/envd', '-isnotfc', '-verbose']
const ENVD_ACTIONS = ['status', 'start', 'stop', 'restart', 'logs'] as const
const E2B_ACTIONS = [
  'run_command',
  'write_file',
  'read_file',
  'list',
  'kill',
  'connect',
  'get_config',
  'list_history',
  'connect_from_history',
] as const

const SPACE = {
  type: 'string' as const,
  description:
    'cmd=应用沙箱 /apps/baiduyunStorage（默认，对齐 bdy cmd）；home=整盘（对齐 bdy home）',
  enum: ['cmd', 'home'],
}

const BDY_TOOLS: Array<{
  name: string
  description: string
  usage: string
  properties: Record<string, unknown>
  required?: string[]
}> = [
  {
    name: 'bdy::ls',
    description: '列出百度网盘目录。默认 cmd 空间（/apps/baiduyunStorage）；相对路径相对该根。',
    usage: '列网盘目录。默认 /apps/baiduyunStorage；整盘用 space=home。',
    properties: {
      path: { type: 'string', description: '目录路径，缺省为空间根' },
      space: SPACE,
    },
  },
  {
    name: 'bdy::search',
    description: '按文件名关键字搜索百度网盘（远程 search，递归）。默认 cmd 空间。',
    usage: '网盘文件名搜索；key 必填，path 为起始目录。',
    properties: {
      key: { type: 'string', description: '搜索关键字' },
      path: { type: 'string', description: '搜索起始目录，缺省为空间根' },
      space: SPACE,
    },
    required: ['key'],
  },
  {
    name: 'bdy::mkdir',
    description: '在百度网盘创建目录（默认 -p 创建父目录）。对齐 bdy cmd mkdir。',
    usage: '创建网盘目录；默认递归创建父目录。',
    properties: {
      path: { type: 'string', description: '要创建的远程目录' },
      parents: { type: 'boolean', description: '是否创建父目录，默认 true' },
      space: SPACE,
    },
    required: ['path'],
  },
  {
    name: 'bdy::rm',
    description: '删除百度网盘文件或目录。对齐 bdy cmd rm/delete（filemanager delete）。',
    usage: '删除网盘路径；给 path 或 paths。不可恢复，路径必须明确。',
    properties: {
      path: { type: 'string', description: '单个路径' },
      paths: { type: 'array', items: { type: 'string' }, description: '多个路径' },
      space: SPACE,
    },
  },
  {
    name: 'bdy::cp',
    description: '复制百度网盘文件/目录（filemanager copy）。to 以 / 结尾视为目标目录。',
    usage: '复制网盘对象；to 以 / 结尾则放到该目录并保留原名。',
    properties: {
      from: { type: 'string', description: '源路径' },
      to: { type: 'string', description: '目标路径或目录（目录请以 / 结尾）' },
      space: SPACE,
    },
    required: ['from', 'to'],
  },
  {
    name: 'bdy::mv',
    description: '移动/重命名百度网盘文件/目录（filemanager move）。to 以 / 结尾视为目标目录。',
    usage: '移动或重命名网盘对象；to 以 / 结尾则移入该目录。',
    properties: {
      from: { type: 'string', description: '源路径' },
      to: { type: 'string', description: '目标路径或目录（目录请以 / 结尾）' },
      space: SPACE,
    },
    required: ['from', 'to'],
  },
]

export function registerDesktopSandboxBdyTools(registry: ToolRegistry, root: DesktopRoot): void {
  const resolveRoot = (sessionId?: string | null) => resolveDesktopRoot(root, sessionId)

  registry.upsert(
    {
      name: 'sandbox::envd',
      description:
        '管理本地自托管 E2B 的 envd Docker 容器：start（拉起/创建）、stop（停止）、restart（重启）、status（状态）、logs（日志）。envd 是 E2B 沙箱内的运行时守护进程，SDK debug 模式直连其端口。经 Docker CLI 操作。',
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
      category: 'sandbox',
    },
    async (args, ctx) => {
      const action = String(args.action ?? '').trim()
      if (!(ENVD_ACTIONS as readonly string[]).includes(action)) {
        return textResult(`action 必须为 ${ENVD_ACTIONS.join(' | ')}`, true)
      }
      const run = async (command: string, timeoutMs = 20_000) =>
        runShell({ command, cwd: resolveRoot(ctx.sessionId), signal: ctx.signal, timeoutMs })
      const ps = await run(
        `docker ps -a --filter name=^/${ENVD_CONTAINER}$ --format '{{.ID}}|{{.State}}|{{.Status}}|{{.Image}}'`,
      )
      if ((ps.exitCode ?? 1) !== 0) {
        return jsonResult({ error: ps.stderr || 'docker unavailable' }, true)
      }
      const row = ps.stdout.trim()
      const [id, state, status, image] = row ? row.split('|') : []
      if (action === 'status') {
        if (!row)
          return jsonResult({ action, container: ENVD_CONTAINER, running: false, exists: false })
        return jsonResult({
          action,
          container: ENVD_CONTAINER,
          id,
          state,
          status,
          image,
          running: state === 'running',
          exists: true,
        })
      }
      if (action === 'start') {
        if (row) {
          const started = await run(`docker start ${ENVD_CONTAINER}`)
          if ((started.exitCode ?? 1) !== 0) {
            return jsonResult({ error: started.stderr || 'docker start failed' }, true)
          }
          return jsonResult({ action, container: ENVD_CONTAINER, created: false, started: true })
        }
        const cmd = ENVD_CMD.join(' ')
        const created = await run(
          `docker run -d -it --name ${ENVD_CONTAINER} -p ${ENVD_PORT}:${ENVD_PORT} ${ENVD_IMAGE} ${cmd}`,
        )
        if ((created.exitCode ?? 1) !== 0) {
          return jsonResult({ error: created.stderr || 'docker run failed' }, true)
        }
        return jsonResult({ action, container: ENVD_CONTAINER, created: true, started: true })
      }
      if (!row) {
        return jsonResult({ error: `container not found: ${ENVD_CONTAINER}` }, true)
      }
      if (action === 'logs') {
        const tail = Math.max(1, Math.min(5000, Number(args.tail ?? 50) || 50))
        const logs = await run(`docker logs --tail ${tail} ${ENVD_CONTAINER}`)
        if ((logs.exitCode ?? 1) !== 0) {
          return jsonResult({ error: logs.stderr || 'docker logs failed' }, true)
        }
        return jsonResult({
          action,
          container: ENVD_CONTAINER,
          tail,
          logs: [logs.stdout, logs.stderr].filter(Boolean).join('\n'),
        })
      }
      const cmd = action === 'stop' ? 'stop' : 'restart'
      const r = await run(`docker ${cmd} ${ENVD_CONTAINER}`)
      if ((r.exitCode ?? 1) !== 0) {
        return jsonResult({ error: r.stderr || `docker ${cmd} failed` }, true)
      }
      return jsonResult(
        action === 'stop'
          ? { action, container: ENVD_CONTAINER, stopped: true }
          : { action, container: ENVD_CONTAINER, restarted: true },
      )
    },
  )

  registry.upsert(
    {
      name: 'sandbox::e2b',
      description:
        '在内部隔离 E2B 沙箱中执行命令/文件操作/生命周期管理，做安全测试而不影响整体系统。action 可选：run_command（执行命令）、write_file / read_file（沙箱文件系统）、list（沙箱信息）、kill（销毁沙箱）、connect（设置连接地址，支持局域网自托管）、get_config（查看当前连接配置）。run_command 受 shell 黑名单约束，命中会弹窗请求批准。',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: [...E2B_ACTIONS], description: '要执行的子操作' },
          command: { type: 'string', description: 'run_command：要在沙箱内执行的命令' },
          path: { type: 'string', description: 'write_file/read_file：沙箱内文件路径' },
          data: { type: 'string', description: 'write_file：要写入的内容' },
          cwd: { type: 'string', description: 'run_command：工作目录（可选）' },
          timeoutMs: { type: 'number', description: 'run_command：超时毫秒（可选）' },
          user: { type: 'string', description: 'run_command：以指定用户执行（可选）' },
          envs: {
            type: 'object',
            description: 'run_command：附加环境变量（可选）',
            additionalProperties: { type: 'string' },
          },
          apiUrl: {
            type: 'string',
            description: 'connect：E2B API 地址（如 http://192.168.1.10:3000）',
          },
          sandboxUrl: {
            type: 'string',
            description: 'connect：沙箱地址（如 http://192.168.1.10:49983）',
          },
          apiKey: { type: 'string', description: 'connect：API key（可选）' },
          domain: { type: 'string', description: 'connect：域名（可选）' },
          template: { type: 'string', description: 'connect：模板名（可选，默认 base）' },
          debug: { type: 'boolean', description: 'connect：是否 debug 直连本地 envd（可选）' },
          id: { type: 'string', description: 'connect_from_history：历史记录 id' },
          sandboxId: { type: 'string', description: 'connect_from_history：按 sandboxId 复用' },
        },
        required: ['action'],
      },
      usage:
        '在内部隔离 E2B 沙箱中执行命令/文件操作/生命周期管理，做安全测试。action：run_command/write_file/read_file/list/kill/connect/get_config 等。',
      source: 'builtin',
      category: 'sandbox',
    },
    async () => {
      if (!process.env.E2B_API_KEY?.trim()) {
        return textResult('未设置 E2B_API_KEY，sandbox::e2b 不可用。', true)
      }
      return unsupported(
        'sandbox::e2b',
        '已检测到 E2B_API_KEY，但 desktop 尚未内嵌 E2B SDK 执行器。请用 web 端，或本机 sandbox::envd + shell::exec。',
      )
    },
  )

  for (const def of BDY_TOOLS) {
    registry.upsert(
      {
        name: def.name,
        description: def.description,
        inputSchema: {
          type: 'object',
          properties: def.properties,
          ...(def.required ? { required: def.required } : {}),
        },
        usage: def.usage,
        source: 'builtin',
        category: 'bdy',
      },
      async (_args, ctx) => {
        const probeCommand =
          process.platform === 'win32'
            ? 'Get-Command bdy-core,bdy -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source'
            : 'command -v bdy-core || command -v bdy || true'
        const probe = await runShell({
          command: probeCommand,
          cwd: resolveRoot(ctx.sessionId),
          signal: ctx.signal,
          timeoutMs: 5_000,
        })
        if (!probe.stdout.trim()) {
          return textResult(`${def.name}：未找到 bdy-core/bdy 二进制。`, true)
        }
        return unsupported(
          def.name,
          `检测到 ${probe.stdout.trim()}，但 desktop 未接线 bdy-core JSON-RPC。请用 web 端网盘工具。`,
        )
      },
    )
  }
}

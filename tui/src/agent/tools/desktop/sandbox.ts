import type { ToolRegistry } from '../../tool-registry.js'
import { rustOnlyHandler, textResult, unsupported } from '../_result.js'
import type { DesktopRoot } from './root.js'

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

export function registerDesktopSandboxTools(registry: ToolRegistry, _root?: DesktopRoot): void {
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
    rustOnlyHandler('sandbox::envd'),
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
}

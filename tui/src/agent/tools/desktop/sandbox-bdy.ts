import type { ToolRegistry } from '../../tool-registry.js'
import { runShell } from '../../run-shell.js'
import { jsonResult, textResult, unsupported } from '../_result.js'

export function registerDesktopSandboxBdyTools(
  registry: ToolRegistry,
  workspaceRoot: string,
): void {
  registry.upsert(
    {
      name: 'sandbox::envd',
      description: '经 Docker 管理 envd 沙箱（desktop：需要本机 docker）。',
      inputSchema: {
        type: 'object',
        properties: { action: { type: 'string' } },
      },
      source: 'builtin',
      category: 'sandbox',
    },
    async (args, ctx) => {
      const action = String(args.action ?? 'status')
      const result = await runShell({
        command: 'docker version --format "{{.Server.Version}}"',
        cwd: workspaceRoot,
        signal: ctx.signal,
        timeoutMs: 10_000,
      })
      if ((result.exitCode ?? 1) !== 0) {
        return textResult('Docker 不可用，无法使用 sandbox::envd。', true)
      }
      return jsonResult({
        ok: true,
        action,
        docker: result.stdout.trim(),
        note: 'desktop 提供探测；完整 envd 生命周期请用 docker CLI / 后续增强。',
      })
    },
  )

  registry.upsert(
    {
      name: 'sandbox::e2b',
      description: 'E2B 云沙箱（需 E2B_API_KEY）。',
      inputSchema: {
        type: 'object',
        properties: { action: { type: 'string' } },
      },
      source: 'builtin',
      category: 'sandbox',
    },
    async () => {
      if (!process.env.E2B_API_KEY?.trim()) {
        return textResult('未设置 E2B_API_KEY，sandbox::e2b 不可用。', true)
      }
      return unsupported(
        'sandbox::e2b',
        '已检测到 E2B_API_KEY，但 desktop 尚未内嵌 E2B SDK 执行器。',
      )
    },
  )

  for (const name of [
    'bdy::ls',
    'bdy::search',
    'bdy::mkdir',
    'bdy::rm',
    'bdy::cp',
    'bdy::mv',
  ] as const) {
    registry.upsert(
      {
        name,
        description: `${name}（desktop：需本机 bdy-core 二进制）。`,
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
        category: 'bdy',
      },
      async (_args, ctx) => {
        const probe = await runShell({
          command: 'command -v bdy-core || command -v bdy || true',
          cwd: workspaceRoot,
          signal: ctx.signal,
          timeoutMs: 5_000,
        })
        if (!probe.stdout.trim()) {
          return textResult(`${name}：未找到 bdy-core/bdy 二进制。`, true)
        }
        return unsupported(name, `检测到 ${probe.stdout.trim()}，RPC 适配未接线。`)
      },
    )
  }
}

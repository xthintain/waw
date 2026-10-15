import type { ToolRegistry } from '../../tool-registry.js'
import { runShell } from '../../run-shell.js'
import { textResult, jsonResult } from '../_result.js'

export function registerDesktopCodeTools(registry: ToolRegistry, workspaceRoot: string): void {
  registry.upsert(
    {
      name: 'code::map',
      description: '调用本机 codemap CLI 查看目录/依赖（需 PATH 上有 codemap）。',
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', description: 'structure|deps|importers|diff' },
          path: { type: 'string' },
          ref: { type: 'string' },
        },
      },
      source: 'builtin',
      category: 'code',
    },
    async (args, ctx) => {
      const mode = String(args.mode ?? 'structure')
      const path = String(args.path ?? '.')
      let cmd = `codemap --exclude node_modules,dist,.git ${JSON.stringify(path)}`
      if (mode === 'deps')
        cmd = `codemap --deps --exclude node_modules,dist,.git ${JSON.stringify(path)}`
      if (mode === 'importers') cmd = `codemap --importers ${JSON.stringify(path)} --depth 2`
      if (mode === 'diff')
        cmd = `codemap --diff --ref ${JSON.stringify(String(args.ref ?? 'main'))}`
      const result = await runShell({
        command: cmd,
        cwd: workspaceRoot,
        signal: ctx.signal,
        timeoutMs: 60_000,
      })
      if ((result.exitCode ?? 1) !== 0) {
        return textResult(
          result.stderr || result.stdout || 'codemap failed（是否已安装 codemap？）',
          true,
        )
      }
      return textResult(result.stdout)
    },
  )

  registry.upsert(
    {
      name: 'code::syntax',
      description: '用 node --check / tsc 等做轻量语法检查（desktop 简化版）。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          language: { type: 'string' },
        },
        required: ['path'],
      },
      source: 'builtin',
      category: 'code',
    },
    async (args, ctx) => {
      const path = String(args.path ?? '')
      if (!path) return textResult('path required', true)
      const lang = String(args.language ?? '').toLowerCase()
      let cmd = `node --check ${JSON.stringify(path)}`
      if (lang === 'ts' || lang === 'typescript' || path.endsWith('.ts') || path.endsWith('.tsx')) {
        cmd = `npx --yes tsc --noEmit --pretty false ${JSON.stringify(path)} 2>&1 | head -n 40`
      }
      const result = await runShell({
        command: cmd,
        cwd: workspaceRoot,
        signal: ctx.signal,
        timeoutMs: 60_000,
      })
      return jsonResult({
        path,
        ok: (result.exitCode ?? 1) === 0,
        output: (result.stdout || result.stderr).slice(0, 8000),
      })
    },
  )
}

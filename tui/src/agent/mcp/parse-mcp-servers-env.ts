// MCP_SERVERS 环境变量 → McpServerConfig[]（JSON 数组）。
// 对齐 agent-service config.ts 的 parseMcpServers 语义，剪裁铁律下独立成文件：
// 纯解析、绝不抛错——JSON 解析失败/非数组/条目缺 name/command → 跳过或忽略。
// 条目 args 仅保留字符串项、env 仅保留字符串值（防坏条目拖到拉起阶段才炸）。
import type { McpServerConfig } from './mcp-client.js'

/** 解析 MCP_SERVERS（JSON 数组）；坏输入一律返回 []，绝不抛 */
export function parseMcpServersEnv(env: NodeJS.ProcessEnv = process.env): McpServerConfig[] {
  const raw = env.MCP_SERVERS
  if (!raw || !raw.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const out: McpServerConfig[] = []
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.name !== 'string' || !rec.name.trim()) continue
    if (typeof rec.command !== 'string' || !rec.command.trim()) continue
    const args = Array.isArray(rec.args)
      ? rec.args.filter((a): a is string => typeof a === 'string')
      : undefined
    const envObj =
      typeof rec.env === 'object' && rec.env !== null && !Array.isArray(rec.env)
        ? Object.fromEntries(
            Object.entries(rec.env as Record<string, unknown>)
              .filter(([, v]) => typeof v === 'string')
              .map(([k, v]) => [k, v as string]),
          )
        : undefined
    out.push({
      name: rec.name.trim(),
      command: rec.command.trim(),
      ...(args ? { args } : {}),
      ...(envObj ? { env: envObj } : {}),
    })
  }
  return out
}

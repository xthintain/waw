// Claude / Codex MCP 配置导入入口：自动识别 + 规范化候选列表。
import type { PluginImportSource } from '@desktop/shared-types'
import { parseClaudeMcpConfig } from './parse-claude-mcp'
import { parseCodexMcpConfig } from './parse-codex-mcp'
import type { ParsedMcpCandidate } from './normalize-mcp-entry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('parse-plugin-import', 'plugin', 'basic')

export interface ParseImportResult {
  detectedSource: 'claude' | 'codex'
  candidates: ParsedMcpCandidate[]
}

export function parsePluginImportContent(
  content: string,
  source: PluginImportSource = 'auto',
  env?: NodeJS.ProcessEnv,
): ParseImportResult {
  log.debug(
    { source, len: content.length, event: 'plugin_import.parse.start' },
    'parse plugin import content',
  )
  const text = content.trim()
  if (!text) throw new Error('content is required')

  if (source === 'claude') {
    const candidates = parseClaudeMcpConfig(text, env)
    if (!candidates) throw new Error('invalid Claude MCP JSON (expected mcpServers map or array)')
    return { detectedSource: 'claude', candidates }
  }

  if (source === 'codex') {
    const candidates = parseCodexMcpConfig(text, env)
    if (!candidates) throw new Error('invalid Codex config (expected [mcp_servers.*] tables)')
    return { detectedSource: 'codex', candidates }
  }

  // auto：JSON 优先，再 TOML
  const asClaude = parseClaudeMcpConfig(text, env)
  if (asClaude) return { detectedSource: 'claude', candidates: asClaude }

  const asCodex = parseCodexMcpConfig(text, env)
  if (asCodex) return { detectedSource: 'codex', candidates: asCodex }

  throw new Error(
    'unrecognized config: provide Claude .mcp.json (mcpServers) or Codex config.toml ([mcp_servers.*])',
  )
}

export type { ParsedMcpCandidate }

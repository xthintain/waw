// 配置解析：环境变量 + ~/.waw/tui/config.json → 只读配置对象。
// 单职责：解析 + 默认值推导（不做业务、不写状态）。
// 独立 CLI 形态：无 gateway/WS，LLM 配置走用户级 config.json（含 API Key，不入仓库）。
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { TuiLlmConfig } from '../agent/llm.js'
import type { McpServerConfig } from '../agent/mcp/mcp-client.js'
import { parseMcpServersEnv } from '../agent/mcp/parse-mcp-servers-env.js'

export interface TuiPluginsConfig {
  /** 插件安装记录落盘文件（plugins.json） */
  storePath: string
  /** 本地目录插件安装根 */
  installDir: string
  /** env MCP 配置（运行时来源 MCP_SERVERS；bootstrap 只检查不拉起） */
  envMcpServers: McpServerConfig[]
}

export interface TuiConfig {
  /** 用户级配置目录（config.json / sessions / logs 都在它下面） */
  configDir: string
  /** 会话 JSONL 落盘目录 */
  sessionsDir: string
  /** 工作区根 = CLI 启动目录（shell/fs 工具落根、AGENTS.md 收集起点） */
  workspaceRoot: string
  /** 日志落盘路径（Ink 占用 stdout，TUI 日志默认必须落盘）；'' 表示关闭 */
  logFile: string
  /** config.json 的 llm 段（文件缺失/解析失败 → undefined，降级 StubLlm） */
  llm: TuiLlmConfig | undefined
  /** 插件 hub 配置段（config.json plugins 段 + 默认值 + MCP_SERVERS env） */
  plugins: TuiPluginsConfig
}

/** config.json 结构（v1 有 llm 段；plugins 段为扩展预留，同文件） */
interface ConfigJson {
  llm?: TuiLlmConfig
  plugins?: {
    storePath?: string
    installDir?: string
    /** 保留字段：env MCP 运行时来源以 MCP_SERVERS 环境变量为准 */
    envMcpServers?: unknown[]
  }
}

/** 读取 config.json 的 llm 段；文件不存在/解析失败返回 undefined（不抛错，走 stub 降级） */
export function readConfigJsonLlm(configDir: string): TuiLlmConfig | undefined {
  const file = path.join(configDir, 'config.json')
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as ConfigJson
    return parsed.llm
  } catch {
    return undefined
  }
}

/** 读取 config.json 的 plugins 段（原始 shape）；文件不存在/解析失败返回 undefined（不抛错） */
export function readConfigJsonPlugins(configDir: string): ConfigJson['plugins'] | undefined {
  const file = path.join(configDir, 'config.json')
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as ConfigJson
    return parsed.plugins
  } catch {
    return undefined
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

/** plugins 完整配置：configDir 推导 + config.json 覆盖 + MCP_SERVERS env（只读、不抛错） */
export function readPluginsConfig(env: NodeJS.ProcessEnv = process.env): TuiPluginsConfig {
  const configDir = env.TUI_CONFIG_DIR?.trim() || path.join(homedir(), '.waw', 'tui')
  const raw = readConfigJsonPlugins(configDir)
  return {
    storePath: str(raw?.storePath) ?? path.join(configDir, 'plugins.json'),
    installDir: str(raw?.installDir) ?? path.join(configDir, 'plugins'),
    envMcpServers: parseMcpServersEnv(env),
  }
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): TuiConfig {
  const configDir = env.TUI_CONFIG_DIR?.trim() || path.join(homedir(), '.waw', 'tui')
  // TUI_LOG_FILE='' 显式留空 → 落盘关闭（stdout），用于重定向调试（会破坏 Ink 渲染）
  const logFile =
    env.TUI_LOG_FILE !== undefined
      ? env.TUI_LOG_FILE.trim()
      : path.join(configDir, 'logs', 'tui.log')
  return {
    configDir,
    sessionsDir: path.join(configDir, 'sessions'),
    workspaceRoot: path.resolve(cwd),
    logFile,
    llm: readConfigJsonLlm(configDir),
    plugins: readPluginsConfig(env),
  }
}

// config/index.ts — resolve AppConfig from env + config.json. Single responsibility.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { LlmReasoningEffort, LlmWireFormat } from '@waw/llm-compat'
import { DEFAULT_BLACKLIST } from '../agent/shell-policy.js'
import { parsePluginServer } from '../plugin-hub/store.js'
import type { PluginServer } from '../plugin-hub/types.js'

export interface AppConfig {
  stub: boolean
  workspaceRoot: string
  configDir: string
  llm: {
    apiKey?: string
    baseUrl?: string
    model: string
    wireFormat: LlmWireFormat
    temperature: number
    reasoningEffort: LlmReasoningEffort
    contextTokens: number
  }
  shellPolicy: { whitelist: string[]; blacklist: string[] }
  /** Plugin ecosystem settings. */
  plugins: {
    /** File the ecosystem records what it knows (absolute). */
    storePath: string
    /** Plugin ids to start during boot rather than on first use. */
    autoLoad: string[]
    /** Servers declared in config.json, already parsed. */
    servers: PluginServer[]
  }
}

export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TUI_CONFIG_DIR?.trim() || join(homedir(), '.waw', 'tui')
}

interface LlmFileShape {
  apiKey?: string
  baseUrl?: string
  model?: string
  wireFormat?: LlmWireFormat
  temperature?: number
  reasoningEffort?: LlmReasoningEffort
  contextTokens?: number
}

interface ShellPolicyFileShape {
  whitelist?: string[]
  blacklist?: string[]
}

/**
 * The plugin ecosystem's settings. `servers` is the declared catalogue — the
 * same shape the plugin store persists, so a server can be declared here or
 * imported later without either path being special.
 */
interface PluginsFileShape {
  /** Where the ecosystem records what it knows (default: `<configDir>/plugins.json`). */
  storePath?: string
  /** Start these plugin ids during boot instead of waiting for a `tool::load`. */
  autoLoad?: string[]
  /** Servers declared straight in the config. */
  servers?: unknown[]
}

interface FileShape {
  llm?: LlmFileShape
  shellPolicy?: ShellPolicyFileShape
  plugins?: PluginsFileShape
}

/** Read config.json if present; never throws on missing/parse error. */
function readFileConfig(configDir: string): FileShape {
  try {
    const text = readFileSync(join(configDir, 'config.json'), 'utf8')
    return JSON.parse(text) as FileShape
  } catch {
    return {}
  }
}

function num(v: string | undefined): number | undefined {
  return v == null ? undefined : Number(v)
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  configDir: string = resolveConfigDir(env),
): AppConfig {
  const file = readFileConfig(configDir)

  const wireFormat: LlmWireFormat =
    (env.WAW_LLM_WIRE_FORMAT?.trim() as LlmWireFormat | '') || file.llm?.wireFormat || 'openai_chat'

  const reasoningEffort: LlmReasoningEffort =
    (env.WAW_LLM_REASONING_EFFORT?.trim() as LlmReasoningEffort | '') ||
    file.llm?.reasoningEffort ||
    'off'

  const apiKey = env.WAW_LLM_API_KEY?.trim() || file.llm?.apiKey || undefined

  return {
    stub: !apiKey,
    workspaceRoot: env.WAW_WS_ROOT?.trim() || process.cwd(),
    configDir,
    llm: {
      apiKey,
      baseUrl: env.WAW_LLM_BASE_URL?.trim() || file.llm?.baseUrl || undefined,
      model: env.WAW_LLM_MODEL?.trim() || file.llm?.model || 'gpt-4o-mini',
      wireFormat,
      temperature: num(env.WAW_LLM_TEMPERATURE) ?? file.llm?.temperature ?? 0.7,
      reasoningEffort,
      contextTokens: num(env.WAW_LLM_CONTEXT_TOKENS) ?? file.llm?.contextTokens ?? 128_000,
    },
    shellPolicy: {
      whitelist: file.shellPolicy?.whitelist ?? [],
      blacklist: file.shellPolicy?.blacklist
        ? [...file.shellPolicy.blacklist]
        : [...DEFAULT_BLACKLIST],
    },
    plugins: {
      // Defaults to the config dir, so the whole ecosystem lives beside the
      // session files and one TUI_CONFIG_DIR relocates all of it.
      storePath: file.plugins?.storePath?.trim() || join(configDir, 'plugins.json'),
      autoLoad: (file.plugins?.autoLoad ?? []).filter((x): x is string => typeof x === 'string'),
      servers: parseServerList(file.plugins?.servers),
    },
  }
}

/** Servers declared in config.json — validated by the store's own parser. */
function parseServerList(raw: unknown): PluginServer[] {
  if (!Array.isArray(raw)) return []
  const out: PluginServer[] = []
  for (const entry of raw) {
    const s = parsePluginServer(entry)
    if (s) out.push(s)
  }
  return out
}

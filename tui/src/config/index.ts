// config/index.ts — resolve AppConfig from env + config.json. Single responsibility.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { LlmReasoningEffort, LlmWireFormat } from '@waw/llm-compat'
import { DEFAULT_BLACKLIST } from '../agent/shell-policy.js'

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

interface FileShape {
  llm?: LlmFileShape
  shellPolicy?: ShellPolicyFileShape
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
  }
}
